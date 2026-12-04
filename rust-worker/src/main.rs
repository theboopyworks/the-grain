//! CustomCrawl distributed crawl worker.
//!
//! A competing consumer on a shared Redis frontier: pop a URL, fetch it, extract
//! title/markdown/links, dedupe (exact + near-duplicate), store the document, and
//! enqueue in-scope links. Run many of these containers to scale a crawl out;
//! `WORKER_CONCURRENCY` sets in-flight fetches per container.
mod config;
mod extract;
mod fetch;
mod scope;
mod simhash;
mod ssrf;
mod store;

use config::Config;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use store::{FrontierItem, JobConfig, Store};
use tokio::sync::{Mutex, Semaphore};
use url::Url;

type JobCache = Arc<Mutex<HashMap<String, JobConfig>>>;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt().with_env_filter(tracing_subscriber::EnvFilter::from_default_env().add_directive("crawl_worker=info".parse()?)).init();

    let cfg = Arc::new(Config::from_env());
    let client = Arc::new(fetch::build_client(&cfg));
    let store = Store::connect(&cfg.redis_url).await?;
    let cache: JobCache = Arc::new(Mutex::new(HashMap::new()));
    let sem = Arc::new(Semaphore::new(cfg.concurrency));

    let shutdown = Arc::new(AtomicBool::new(false));
    {
        let s = shutdown.clone();
        tokio::spawn(async move {
            let _ = tokio::signal::ctrl_c().await;
            s.store(true, Ordering::SeqCst);
        });
    }

    tracing::info!(concurrency = cfg.concurrency, redis = %cfg.redis_url, "worker up");

    while !shutdown.load(Ordering::SeqCst) {
        let permit = sem.clone().acquire_owned().await.unwrap();
        match store.next().await {
            Ok(Some(item)) => {
                let (store, client, cfg, cache) = (store.clone(), client.clone(), cfg.clone(), cache.clone());
                tokio::spawn(async move {
                    if let Err(e) = handle(&store, &client, &cfg, &cache, item).await {
                        tracing::debug!(error = %e, "item failed");
                    }
                    drop(permit);
                });
            }
            Ok(None) => {
                drop(permit);
                tokio::time::sleep(cfg.poll_timeout).await;
            }
            Err(e) => {
                drop(permit);
                tracing::warn!(error = %e, "redis pop failed");
                tokio::time::sleep(std::time::Duration::from_millis(500)).await;
            }
        }
    }

    // Drain in-flight work before exiting.
    let _ = sem.acquire_many(cfg.concurrency as u32).await;
    tracing::info!("worker drained, exiting");
    Ok(())
}

async fn job_config(cache: &JobCache, store: &Store, job: &str) -> anyhow::Result<Option<JobConfig>> {
    if let Some(c) = cache.lock().await.get(job).cloned() {
        return Ok(Some(c));
    }
    let loaded = store.load_job(job).await?;
    if let Some(c) = &loaded {
        cache.lock().await.insert(job.to_string(), c.clone());
    }
    Ok(loaded)
}

fn content_hash(markdown: &str) -> String {
    let normalized = markdown.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    let mut h = Sha256::new();
    h.update(normalized.as_bytes());
    format!("{:x}", h.finalize())
}

/// Process one frontier item end to end. `proc` is always incremented so the job
/// completes even when an item is skipped or fails.
async fn handle(store: &Store, client: &reqwest::Client, cfg: &Config, cache: &JobCache, item: FrontierItem) -> anyhow::Result<()> {
    let job = item.job.clone();
    let jc = match job_config(cache, store, &job).await? {
        Some(j) => j,
        None => {
            finish(store, &job).await?;
            return Ok(());
        }
    };

    // Limit reached: drain without fetching.
    if store.done_count(&job).await? >= jc.limit {
        finish(store, &job).await?;
        return Ok(());
    }

    let url = match Url::parse(&item.url) {
        Ok(u) => u,
        Err(_) => {
            finish(store, &job).await?;
            return Ok(());
        }
    };

    let fetched = match fetch::fetch(client, &url, cfg).await {
        Ok(f) => f,
        Err(e) => {
            tracing::debug!(url = %item.url, error = %e, "fetch failed");
            finish(store, &job).await?;
            return Ok(());
        }
    };

    if !fetch::is_html(&fetched.content_type) {
        // Non-HTML (PDF/image/etc) is left to the Node pipeline; record nothing here.
        finish(store, &job).await?;
        return Ok(());
    }

    let ex = extract::extract(&fetched.body, &fetched.final_url, jc.only_main);
    let hash = content_hash(&ex.markdown);

    let mut duplicate = false;
    if jc.dedupe_content && !ex.markdown.is_empty() {
        if !store.content_new(&job, &hash).await? {
            duplicate = true;
        } else if store.is_near_dup(&job, simhash::simhash(&ex.markdown)).await? {
            duplicate = true;
        }
    }

    if !duplicate && store.done_count(&job).await? < jc.limit {
        let doc = serde_json::json!({
            "url": item.url,
            "finalUrl": fetched.final_url.to_string(),
            "statusCode": fetched.status,
            "title": ex.title,
            "description": ex.description,
            "canonical": ex.canonical,
            "markdown": ex.markdown,
            "linkCount": ex.links.len(),
            "contentHash": hash,
            "depth": item.depth,
            "engine": "rust-fetch",
        });
        store.push_doc(&job, &doc.to_string()).await?;
        store.hincr(&job, "done", 1).await?;
    }

    // Discover and enqueue in-scope links.
    if store.done_count(&job).await? < jc.limit {
        for link in &ex.links {
            if let Ok(lu) = Url::parse(link) {
                if jc.scope.in_scope(&lu, item.depth + 1) {
                    let key = jc.scope.dedupe_key(&lu);
                    if store.mark_seen(&job, &key).await? {
                        store.hincr(&job, "enq", 1).await?;
                        let next = serde_json::json!({ "job": job, "url": link, "depth": item.depth + 1 });
                        store.enqueue(&next.to_string()).await?;
                    }
                }
            }
        }
    }

    finish(store, &job).await
}

/// Mark one item processed; if every enqueued item is now processed, close the job.
async fn finish(store: &Store, job: &str) -> anyhow::Result<()> {
    let proc = store.hincr(job, "proc", 1).await?;
    let enq = store.hget_usize(job, "enq").await? as i64;
    if proc >= enq {
        store.set_status(job, "done").await?;
    }
    Ok(())
}
