use std::path::PathBuf;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Mutex;

const VROID_API_VERSION: &str = "11";
const VROID_BASE_URL: &str = "https://hub.vroid.com";
pub const REDIRECT_URI: &str = "http://127.0.0.1:47890/vroid/callback";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VroidConfig {
    pub client_id: String,
    pub client_secret: String,
    pub access_token: Option<String>,
    pub refresh_token: Option<String>,
    pub expires_at: Option<u64>,
    pub default_model_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VroidStatus {
    pub configured: bool,
    pub authenticated: bool,
    pub client_id: String,
    pub default_model_id: Option<String>,
}

pub struct VroidState {
    pub config: Mutex<VroidConfig>,
    pub pending_oauth_state: Mutex<Option<String>>,
    pub pending_code_verifier: Mutex<Option<String>>,
    pub store_path: PathBuf,
    pub http: reqwest::Client,
}

impl VroidState {
    pub fn load(app: &AppHandle) -> Arc<Self> {
        let dir = app
            .path()
            .app_data_dir()
            .unwrap_or_else(|_| PathBuf::from("."));
        let _ = std::fs::create_dir_all(&dir);
        let store_path = dir.join("vroid.json");

        let config = std::fs::read_to_string(&store_path)
            .ok()
            .and_then(|s| serde_json::from_str::<VroidConfig>(&s).ok())
            .unwrap_or_default();

        Arc::new(Self {
            config: Mutex::new(config),
            pending_oauth_state: Mutex::new(None),
            pending_code_verifier: Mutex::new(None),
            store_path,
            http: reqwest::Client::new(),
        })
    }

    async fn save(&self, cfg: &VroidConfig) {
        if let Ok(json) = serde_json::to_string_pretty(cfg) {
            let _ = std::fs::write(&self.store_path, json);
        }
    }
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: Option<u64>,
}

#[derive(Deserialize)]
struct LicenseEnvelope {
    data: LicenseData,
}

#[derive(Deserialize)]
struct LicenseData {
    id: String,
}

async fn exchange_code(
    state: &VroidState,
    code: &str,
    code_verifier: &str,
) -> Result<(), String> {
    let (client_id, client_secret) = {
        let cfg = state.config.lock().await;
        (cfg.client_id.clone(), cfg.client_secret.clone())
    };

    if client_id.is_empty() || client_secret.is_empty() {
        return Err("VRoid Hub client_id and client_secret are not configured".into());
    }

    let res = state
        .http
        .post(format!("{VROID_BASE_URL}/oauth/token"))
        .header("X-Api-Version", VROID_API_VERSION)
        .form(&[
            ("client_id", client_id.as_str()),
            ("client_secret", client_secret.as_str()),
            ("redirect_uri", REDIRECT_URI),
            ("grant_type", "authorization_code"),
            ("code", code),
            ("code_verifier", code_verifier),
        ])
        .send()
        .await
        .map_err(|e| format!("Token request failed: {e}"))?;

    if !res.status().is_success() {
        let status = res.status();
        let text = res.text().await.unwrap_or_default();
        return Err(format!("Token exchange failed ({status}): {text}"));
    }

    let tok: TokenResponse = res
        .json()
        .await
        .map_err(|e| format!("Invalid token JSON: {e}"))?;

    let mut cfg = state.config.lock().await;
    cfg.access_token = Some(tok.access_token);
    if tok.refresh_token.is_some() {
        cfg.refresh_token = tok.refresh_token;
    }
    cfg.expires_at = tok.expires_in.map(|secs| now_secs() + secs);
    state.save(&cfg).await;

    Ok(())
}

async fn ensure_access_token(state: &VroidState) -> Result<String, String> {
    let cfg = state.config.lock().await.clone();
    let Some(token) = cfg.access_token.clone() else {
        return Err("Not signed in to VRoid Hub".into());
    };

    let expired = cfg
        .expires_at
        .map(|exp| now_secs() + 60 >= exp)
        .unwrap_or(false);

    if !expired {
        return Ok(token);
    }

    let Some(refresh_token) = cfg.refresh_token.clone() else {
        return Err("VRoid Hub token expired; please sign in again".into());
    };

    let res = state
        .http
        .post(format!("{VROID_BASE_URL}/oauth/token"))
        .header("X-Api-Version", VROID_API_VERSION)
        .form(&[
            ("client_id", cfg.client_id.as_str()),
            ("client_secret", cfg.client_secret.as_str()),
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token.as_str()),
        ])
        .send()
        .await
        .map_err(|e| format!("Token refresh failed: {e}"))?;

    if !res.status().is_success() {
        return Err("Token refresh rejected; please sign in again".into());
    }

    let tok: TokenResponse = res
        .json()
        .await
        .map_err(|e| format!("Invalid refresh JSON: {e}"))?;

    let mut locked = state.config.lock().await;
    locked.access_token = Some(tok.access_token.clone());
    if tok.refresh_token.is_some() {
        locked.refresh_token = tok.refresh_token;
    }
    locked.expires_at = tok.expires_in.map(|secs| now_secs() + secs);
    state.save(&locked).await;

    Ok(tok.access_token)
}

pub async fn handle_oauth_callback(
    app: &AppHandle,
    query: &str,
) -> (u16, String) {
    let state = app.state::<Arc<VroidState>>().inner().clone();

    let mut code = None;
    let mut returned_state = None;
    let mut error = None;

    for pair in query.split('&') {
        let mut kv = pair.splitn(2, '=');
        let k = kv.next().unwrap_or("");
        let v = kv.next().unwrap_or("");
        match k {
            "code" => code = Some(v.to_string()),
            "state" => returned_state = Some(v.to_string()),
            "error" => error = Some(v.to_string()),
            _ => {}
        }
    }

    if let Some(err) = error {
        let _ = app.emit("vroid://auth", serde_json::json!({ "ok": false, "error": err }));
        return (
            400,
            format!("<html><body><h3>VRoid Hub auth failed: {err}</h3></body></html>"),
        );
    }

    let expected_state = state.pending_oauth_state.lock().await.take();
    if expected_state.as_deref() != returned_state.as_deref() {
        let _ = app.emit(
            "vroid://auth",
            serde_json::json!({ "ok": false, "error": "OAuth state mismatch" }),
        );
        return (
            400,
            "<html><body><h3>OAuth state mismatch.</h3></body></html>".to_string(),
        );
    }

    let Some(code) = code else {
        return (
            400,
            "<html><body><h3>Missing authorization code.</h3></body></html>".to_string(),
        );
    };

    let code_verifier = state
        .pending_code_verifier
        .lock()
        .await
        .take()
        .unwrap_or_default();

    match exchange_code(&state, &code, &code_verifier).await {
        Ok(()) => {
            let _ = app.emit("vroid://auth", serde_json::json!({ "ok": true }));
            (
                200,
                "<html><body style='font-family:sans-serif;padding:24px'>\
                 <h2>Connected to VRoid Hub!</h2>\
                 <p>You can close this browser tab and return to Agent Mascot.</p>\
                 </body></html>"
                    .to_string(),
            )
        }
        Err(err) => {
            let _ = app.emit("vroid://auth", serde_json::json!({ "ok": false, "error": err }));
            (
                500,
                format!("<html><body><h3>VRoid Hub auth error: {err}</h3></body></html>"),
            )
        }
    }
}

#[tauri::command]
pub async fn vroid_get_status(
    state: State<'_, Arc<VroidState>>,
) -> Result<VroidStatus, String> {
    let cfg = state.config.lock().await;
    Ok(VroidStatus {
        configured: !cfg.client_id.is_empty() && !cfg.client_secret.is_empty(),
        authenticated: cfg.access_token.is_some(),
        client_id: cfg.client_id.clone(),
        default_model_id: cfg.default_model_id.clone(),
    })
}

#[tauri::command]
pub async fn vroid_configure(
    state: State<'_, Arc<VroidState>>,
    client_id: String,
    client_secret: String,
    default_model_id: Option<String>,
) -> Result<(), String> {
    let mut cfg = state.config.lock().await;
    cfg.client_id = client_id.trim().to_string();
    if !client_secret.trim().is_empty() {
        cfg.client_secret = client_secret.trim().to_string();
    }
    if let Some(model_id) = default_model_id {
        let trimmed = model_id.trim().to_string();
        cfg.default_model_id = if trimmed.is_empty() { None } else { Some(trimmed) };
    }
    state.save(&cfg).await;
    Ok(())
}

#[tauri::command]
pub async fn vroid_start_auth(
    state: State<'_, Arc<VroidState>>,
) -> Result<(), String> {
    let client_id = {
        let cfg = state.config.lock().await;
        if cfg.client_id.is_empty() || cfg.client_secret.is_empty() {
            return Err("Save your VRoid Hub Client ID and Client Secret first".into());
        }
        cfg.client_id.clone()
    };

    let mut random_bytes = [0u8; 32];
    getrandom::fill(&mut random_bytes)
        .map_err(|e| format!("Failed generating PKCE verifier: {e}"))?;
    let code_verifier = URL_SAFE_NO_PAD.encode(random_bytes);
    let challenge_digest = Sha256::digest(code_verifier.as_bytes());
    let code_challenge = URL_SAFE_NO_PAD.encode(challenge_digest);

    let csrf = format!("mascot_{}", now_secs());
    *state.pending_oauth_state.lock().await = Some(csrf.clone());
    *state.pending_code_verifier.lock().await = Some(code_verifier);

    let url = format!(
        "{VROID_BASE_URL}/oauth/authorize?response_type=code&client_id={}&redirect_uri={}&scope=default&state={}&code_challenge={}&code_challenge_method=S256",
        encode_uri_component(&client_id),
        encode_uri_component(REDIRECT_URI),
        encode_uri_component(&csrf),
        encode_uri_component(&code_challenge),
    );

    open::that(url).map_err(|e| format!("Failed to open browser: {e}"))
}

#[tauri::command]
pub async fn vroid_load_model(
    state: State<'_, Arc<VroidState>>,
    character_model_id: String,
) -> Result<Vec<u8>, String> {
    let model_id = extract_model_id(&character_model_id)?;
    let token = ensure_access_token(&state).await?;

    // 1. Issue download license
    let lic_res = state
        .http
        .post(format!("{VROID_BASE_URL}/api/download_licenses"))
        .header("Authorization", format!("Bearer {token}"))
        .header("X-Api-Version", VROID_API_VERSION)
        .json(&serde_json::json!({ "character_model_id": model_id }))
        .send()
        .await
        .map_err(|e| format!("License request failed: {e}"))?;

    if !lic_res.status().is_success() {
        let status = lic_res.status();
        let text = lic_res.text().await.unwrap_or_default();
        if status.as_u16() == 404 {
            // Check model metadata to give a clearer reason for 404
            let meta_status = state
                .http
                .get(format!("{VROID_BASE_URL}/api/character_models/{model_id}"))
                .header("Authorization", format!("Bearer {token}"))
                .header("X-Api-Version", VROID_API_VERSION)
                .send()
                .await
                .map(|r| r.status().as_u16())
                .unwrap_or(0);
            if meta_status == 200 {
                return Err(
                    "Model exists on VRoid Hub, but a download license could not be issued (404). \
                     Unapproved/personal VRoid Hub OAuth apps can usually only load models you own \
                     (or models you have hearted if third-party app use is enabled)."
                        .to_string(),
                );
            }
        }
        return Err(format!("Could not issue VRoid Hub download license ({status}): {text}"));
    }

    let license: LicenseEnvelope = lic_res
        .json()
        .await
        .map_err(|e| format!("Invalid license response: {e}"))?;

    // 2. Download VRM bytes (reqwest follows the 302 S3 presigned URL redirect)
    let dl_res = state
        .http
        .get(format!(
            "{VROID_BASE_URL}/api/download_licenses/{}/download",
            license.data.id
        ))
        .header("Authorization", format!("Bearer {token}"))
        .header("X-Api-Version", VROID_API_VERSION)
        .send()
        .await
        .map_err(|e| format!("Model download failed: {e}"))?;

    if !dl_res.status().is_success() {
        let status = dl_res.status();
        let text = dl_res.text().await.unwrap_or_default();
        return Err(format!("Model download failed ({status}): {text}"));
    }

    let bytes = dl_res
        .bytes()
        .await
        .map_err(|e| format!("Failed reading VRM bytes: {e}"))?;

    // Remember this model as default for future launches
    {
        let mut cfg = state.config.lock().await;
        cfg.default_model_id = Some(model_id);
        state.save(&cfg).await;
    }

    Ok(bytes.to_vec())
}

fn extract_model_id(input: &str) -> Result<String, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("Character model ID or URL is empty".into());
    }
    if let Some(after_models) = trimmed.split("/models/").nth(1) {
        let id = after_models
            .split(['?', '#', '/'])
            .next()
            .unwrap_or("")
            .trim();
        if !id.is_empty() {
            return Ok(id.to_string());
        }
    }
    Ok(trimmed.to_string())
}

fn encode_uri_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => {
                out.push_str(&format!("%{:02X}", b));
            }
        }
    }
    out
}
