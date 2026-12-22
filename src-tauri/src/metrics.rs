//! Opt-in process counters. No URLs, request bodies, tokens or player identifiers.
use std::sync::{
    OnceLock,
    atomic::{AtomicU64, Ordering::Relaxed},
};
use std::time::Instant;

#[derive(Default)]
pub struct Counter {
    calls: AtomicU64,
    hits: AtomicU64,
    elapsed_ms: AtomicU64,
}

pub static RIOT: Counter = Counter::new();
pub static OP_GG: Counter = Counter::new();
pub static LOCAL: Counter = Counter::new();
pub static SNAPSHOT: Counter = Counter::new();
pub static DISK: Counter = Counter::new();

impl Counter {
    const fn new() -> Self {
        Self {
            calls: AtomicU64::new(0),
            hits: AtomicU64::new(0),
            elapsed_ms: AtomicU64::new(0),
        }
    }
    pub fn hit(&self) {
        self.hits.fetch_add(1, Relaxed);
    }
    pub fn start(&self) -> Timer<'_> {
        self.calls.fetch_add(1, Relaxed);
        Timer(self, Instant::now())
    }
}
pub struct Timer<'a>(&'a Counter, Instant);
impl Drop for Timer<'_> {
    fn drop(&mut self) {
        self.0
            .elapsed_ms
            .fetch_add(self.1.elapsed().as_millis() as u64, Relaxed);
    }
}

pub fn report() {
    static ENABLED: OnceLock<bool> = OnceLock::new();
    if !*ENABLED.get_or_init(|| std::env::var("DOZOR_METRICS").as_deref() == Ok("1")) {
        return;
    }
    static LAST: std::sync::Mutex<Option<Instant>> = std::sync::Mutex::new(None);
    let Ok(mut last) = LAST.try_lock() else {
        return;
    };
    if last.is_some_and(|t| t.elapsed().as_secs() < 60) {
        return;
    }
    *last = Some(Instant::now());
    for (name, c) in [
        ("riot", &RIOT),
        ("opgg", &OP_GG),
        ("local_json", &LOCAL),
        ("disk", &DISK),
        ("snapshot", &SNAPSHOT),
    ] {
        eprintln!(
            "dozor {name} calls={} hits={} total_ms={}",
            c.calls.load(Relaxed),
            c.hits.load(Relaxed),
            c.elapsed_ms.load(Relaxed)
        );
    }
}
