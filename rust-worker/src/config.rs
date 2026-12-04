//! Worker configuration, read once from the environment. Mirrors the knobs the
//! Node process exposes so the two engines behave the same way.
use std::time::Duration;

#[derive(Clone)]
pub struct Config {
    pub redis_url: String,
    /// In-flight fetches per worker process. Scale out with more containers.
    pub concurrency: usize,
    pub user_agent: String,
    pub request_timeout: Duration,
    pub max_body_bytes: usize,
    /// When false (default), hosts resolving to private/loopback IPs are blocked (SSRF guard).
    pub allow_local_urls: bool,
    /// BLPOP timeout; also how often an idle worker re-checks for shutdown.
    pub poll_timeout: Duration,
}

fn env_usize(key: &str, default: usize) -> usize {
    std::env::var(key).ok().and_then(|v| v.parse().ok()).unwrap_or(default)
}

impl Config {
    pub fn from_env() -> Self {
        Config {
            redis_url: std::env::var("REDIS_URL").unwrap_or_else(|_| "redis://127.0.0.1:6379".into()),
            concurrency: env_usize("WORKER_CONCURRENCY", 16).max(1),
            user_agent: std::env::var("USER_AGENT").unwrap_or_else(|_| {
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36".into()
            }),
            request_timeout: Duration::from_millis(env_usize("REQUEST_TIMEOUT_MS", 45_000) as u64),
            max_body_bytes: env_usize("MAX_BODY_BYTES", 50 * 1024 * 1024),
            allow_local_urls: std::env::var("ALLOW_LOCAL_URLS").map(|v| v == "true").unwrap_or(false),
            poll_timeout: Duration::from_millis(env_usize("POLL_TIMEOUT_MS", 2000) as u64),
        }
    }
}
