//! HTTP fetch with manual redirect following so each hop passes the SSRF guard,
//! a body-size cap, and charset-tolerant decoding. Mirrors Node's guardedFetch.
use crate::config::Config;
use crate::ssrf;
use futures_util::StreamExt;
use url::Url;

pub struct Fetched {
    pub final_url: Url,
    pub status: u16,
    pub content_type: String,
    pub body: String,
}

const MAX_REDIRECTS: usize = 10;

pub fn build_client(cfg: &Config) -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(cfg.user_agent.clone())
        .redirect(reqwest::redirect::Policy::none())
        .timeout(cfg.request_timeout)
        .build()
        .expect("client builds")
}

pub async fn fetch(client: &reqwest::Client, start: &Url, cfg: &Config) -> anyhow::Result<Fetched> {
    let mut current = start.clone();
    for _ in 0..=MAX_REDIRECTS {
        ssrf::assert_public(&current, cfg.allow_local_urls).await?;
        let resp = client
            .get(current.clone())
            .header("accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
            .header("accept-language", "en-US,en;q=0.9")
            .send()
            .await?;
        let status = resp.status();
        if status.is_redirection() {
            if let Some(loc) = resp.headers().get("location").and_then(|v| v.to_str().ok()) {
                current = current.join(loc)?;
                continue;
            }
        }
        let content_type = resp
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();

        // Stream with a hard size cap.
        let mut buf: Vec<u8> = Vec::new();
        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk?;
            if buf.len() + chunk.len() > cfg.max_body_bytes {
                anyhow::bail!("body exceeds {} bytes", cfg.max_body_bytes);
            }
            buf.extend_from_slice(&chunk);
        }
        let body = decode(&buf, &content_type);
        return Ok(Fetched { final_url: current, status: status.as_u16(), content_type, body });
    }
    anyhow::bail!("too many redirects from {start}")
}

fn decode(bytes: &[u8], content_type: &str) -> String {
    // Honor a charset in the Content-Type when it's a common one; else UTF-8.
    let charset = content_type
        .split(';')
        .find_map(|p| p.trim().strip_prefix("charset="))
        .map(|c| c.trim_matches('"').to_ascii_lowercase());
    match charset.as_deref() {
        Some("utf-8") | Some("utf8") | None => String::from_utf8_lossy(bytes).into_owned(),
        Some("iso-8859-1") | Some("latin1") | Some("windows-1252") => bytes.iter().map(|&b| b as char).collect(),
        _ => String::from_utf8_lossy(bytes).into_owned(),
    }
}

pub fn is_html(content_type: &str) -> bool {
    content_type.contains("html") || content_type.contains("xml") || content_type.is_empty()
}
