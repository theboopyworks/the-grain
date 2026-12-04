//! Redis contract shared with the Node API. Workers are competing consumers on a
//! single global frontier list; everything else is namespaced per job id.
//!
//! Keys:
//!   cc:frontier                 LIST  of {"job","url","depth"} (BLPOP by workers)
//!   cc:job:{j}:meta             HASH  scope config + counters (enq, proc, done, status)
//!   cc:job:{j}:seen             SET   dedupe keys of URLs already enqueued
//!   cc:job:{j}:content          SET   sha256 of page markdown (exact dedupe)
//!   cc:job:{j}:simband:{i}      HASH  band value -> representative simhash (near dedupe)
//!   cc:job:{j}:docs             LIST  result documents as JSON
use crate::scope::Scope;
use crate::simhash;
use redis::aio::ConnectionManager;
use redis::AsyncCommands;
use regex::Regex;
use serde::Deserialize;

#[derive(Debug, Deserialize)]
pub struct FrontierItem {
    pub job: String,
    pub url: String,
    #[serde(default)]
    pub depth: usize,
}

#[derive(Clone)]
pub struct JobConfig {
    pub scope: Scope,
    pub limit: usize,
    pub only_main: bool,
    pub dedupe_content: bool,
}

#[derive(Clone)]
pub struct Store {
    conn: ConnectionManager,
}

fn compile(list_json: &str) -> Vec<Regex> {
    serde_json::from_str::<Vec<String>>(list_json)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|p| Regex::new(&p).ok())
        .collect()
}

impl Store {
    pub async fn connect(url: &str) -> anyhow::Result<Self> {
        let client = redis::Client::open(url)?;
        let conn = ConnectionManager::new(client).await?;
        Ok(Store { conn })
    }

    /// Non-blocking pop of the next frontier item. LPOP (not BLPOP) so it never
    /// stalls the shared multiplexed connection; the caller backs off when empty.
    pub async fn next(&self) -> anyhow::Result<Option<FrontierItem>> {
        let mut c = self.conn.clone();
        let payload: Option<String> = c.lpop("cc:frontier", None).await?;
        Ok(payload.and_then(|p| serde_json::from_str(&p).ok()))
    }

    pub async fn load_job(&self, job: &str) -> anyhow::Result<Option<JobConfig>> {
        let mut c = self.conn.clone();
        let key = format!("cc:job:{job}:meta");
        let m: std::collections::HashMap<String, String> = c.hgetall(&key).await?;
        if m.is_empty() {
            return Ok(None);
        }
        let get = |k: &str| m.get(k).cloned().unwrap_or_default();
        let scope = Scope {
            host: get("host").to_ascii_lowercase(),
            allow_subdomains: get("allow_subdomains") == "1",
            allow_external: get("allow_external") == "1",
            max_depth: m.get("max_depth").and_then(|v| v.parse().ok()),
            include: compile(&get("include")),
            exclude: compile(&get("exclude")),
            regex_on_full_url: get("regex_full") == "1",
            ignore_query: get("ignore_query") == "1",
        };
        Ok(Some(JobConfig {
            scope,
            limit: m.get("limit").and_then(|v| v.parse().ok()).unwrap_or(10_000),
            only_main: get("only_main") != "0",
            dedupe_content: get("dedupe_content") != "0",
        }))
    }

    pub async fn done_count(&self, job: &str) -> anyhow::Result<usize> {
        let mut c = self.conn.clone();
        let v: Option<usize> = c.hget(format!("cc:job:{job}:meta"), "done").await?;
        Ok(v.unwrap_or(0))
    }

    /// Returns true if this URL key was newly added (should be enqueued).
    pub async fn mark_seen(&self, job: &str, key: &str) -> anyhow::Result<bool> {
        let mut c = self.conn.clone();
        let added: i64 = c.sadd(format!("cc:job:{job}:seen"), key).await?;
        Ok(added == 1)
    }

    pub async fn enqueue(&self, item_json: &str) -> anyhow::Result<()> {
        let mut c = self.conn.clone();
        let _: () = c.rpush("cc:frontier", item_json).await?;
        Ok(())
    }

    pub async fn hincr(&self, job: &str, field: &str, by: i64) -> anyhow::Result<i64> {
        let mut c = self.conn.clone();
        Ok(c.hincr(format!("cc:job:{job}:meta"), field, by).await?)
    }

    pub async fn hget_usize(&self, job: &str, field: &str) -> anyhow::Result<usize> {
        let mut c = self.conn.clone();
        let v: Option<usize> = c.hget(format!("cc:job:{job}:meta"), field).await?;
        Ok(v.unwrap_or(0))
    }

    pub async fn set_status(&self, job: &str, status: &str) -> anyhow::Result<()> {
        let mut c = self.conn.clone();
        let _: () = c.hset(format!("cc:job:{job}:meta"), "status", status).await?;
        Ok(())
    }

    /// Exact-content dedupe. Returns true if the content is new.
    pub async fn content_new(&self, job: &str, hash: &str) -> anyhow::Result<bool> {
        let mut c = self.conn.clone();
        let added: i64 = c.sadd(format!("cc:job:{job}:content"), hash).await?;
        Ok(added == 1)
    }

    /// Near-duplicate check + record via LSH banding. Returns true if a near
    /// duplicate (Hamming <= threshold) already exists.
    pub async fn is_near_dup(&self, job: &str, hash: u64) -> anyhow::Result<bool> {
        let mut c = self.conn.clone();
        let mut dup = false;
        for (i, value) in simhash::bands(hash) {
            let key = format!("cc:job:{job}:simband:{i}");
            let field = value.to_string();
            let existing: Option<u64> = c.hget(&key, &field).await?;
            if let Some(prev) = existing {
                if simhash::hamming(prev, hash) <= simhash::HAMMING_THRESHOLD {
                    dup = true;
                    break;
                }
            }
        }
        if !dup {
            for (i, value) in simhash::bands(hash) {
                let key = format!("cc:job:{job}:simband:{i}");
                let _: () = c.hset(&key, value.to_string(), hash).await?;
            }
        }
        Ok(dup)
    }

    pub async fn push_doc(&self, job: &str, doc_json: &str) -> anyhow::Result<()> {
        let mut c = self.conn.clone();
        let _: () = c.rpush(format!("cc:job:{job}:docs"), doc_json).await?;
        Ok(())
    }
}
