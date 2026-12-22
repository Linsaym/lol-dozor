use reqwest::header::HeaderMap;
use std::{
    collections::VecDeque,
    time::{Duration, Instant},
};

const GAP: Duration = Duration::from_millis(100);
const WINDOW: Duration = Duration::from_secs(120);
const BUDGET: usize = 90;

#[derive(Default)]
pub(super) struct Limits {
    requests: VecDeque<Instant>,
    pause_until: Option<Instant>,
}

impl Limits {
    pub fn paused(&self) -> bool {
        self.pause_until.is_some_and(|until| until > Instant::now())
    }

    // Called with the shared Riot lock held, after the cache lookup.
    pub fn reserve(&mut self, now: Instant) -> Duration {
        while self
            .requests
            .front()
            .is_some_and(|at| now.duration_since(*at) >= WINDOW)
        {
            self.requests.pop_front();
        }
        let mut wait = self
            .pause_until
            .map_or(Duration::ZERO, |until| until.saturating_duration_since(now));
        if let Some(last) = self.requests.back() {
            wait = wait.max(GAP.saturating_sub(now.duration_since(*last)));
        }
        if self.requests.len() >= BUDGET {
            wait = wait.max(WINDOW.saturating_sub(now.duration_since(self.requests[0])));
        }
        if wait.is_zero() {
            self.requests.push_back(now);
        }
        wait
    }

    pub fn observe(&mut self, headers: &HeaderMap, limited: bool, now: Instant) {
        let mut seconds = 0;
        if limited {
            seconds = headers
                .get("Retry-After")
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.parse::<u32>().ok())
                .unwrap_or(60)
                .max(1);
        }
        // Server counters also cover requests made before this process started.
        for (limit_header, count_header) in [
            ("X-App-Rate-Limit", "X-App-Rate-Limit-Count"),
            ("X-Method-Rate-Limit", "X-Method-Rate-Limit-Count"),
        ] {
            let counts = windows(headers, count_header);
            for (limit, period) in windows(headers, limit_header) {
                if counts
                    .clone()
                    .any(|(used, window)| window == period && used >= limit.saturating_sub(1))
                {
                    seconds = seconds.max(period);
                }
            }
        }
        if seconds > 0 {
            let until = now + Duration::from_secs(seconds.into());
            self.pause_until = Some(self.pause_until.map_or(until, |current| current.max(until)));
        }
    }
}

fn windows<'a>(
    headers: &'a HeaderMap,
    name: &str,
) -> impl Iterator<Item = (u32, u32)> + Clone + 'a {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .split(',')
        .filter_map(|pair| {
            let (count, period) = pair.trim().split_once(':')?;
            Some((count.parse().ok()?, period.parse().ok()?))
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rolling_window_and_spacing_apply_across_requests() {
        let mut limits = Limits::default();
        let start = Instant::now();
        for index in 0..90 {
            let at = start + GAP * index;
            assert_eq!(limits.reserve(at), Duration::ZERO);
            assert_eq!(
                limits.reserve(at),
                if index == 89 {
                    WINDOW - GAP * index
                } else {
                    GAP
                }
            );
        }
        assert_eq!(
            limits.reserve(start + Duration::from_secs(10)),
            Duration::from_secs(110)
        );
        assert_eq!(limits.reserve(start + WINDOW), Duration::ZERO);
        assert_eq!(limits.reserve(start + WINDOW + GAP), Duration::ZERO);
    }

    #[test]
    fn server_counters_and_retry_after_extend_the_pause() {
        let mut limits = Limits::default();
        let now = Instant::now();
        let mut headers = HeaderMap::new();
        headers.insert("X-App-Rate-Limit", "20:1,100:120".parse().unwrap());
        headers.insert("X-App-Rate-Limit-Count", "22:120,1:1".parse().unwrap());
        headers.insert("X-Method-Rate-Limit", "5:10".parse().unwrap());
        headers.insert("X-Method-Rate-Limit-Count", "4:10".parse().unwrap());
        limits.observe(&headers, false, now);
        assert_eq!(limits.reserve(now), Duration::from_secs(10));
        headers.insert("Retry-After", "25".parse().unwrap());
        limits.observe(&headers, true, now);
        headers.insert("Retry-After", "1".parse().unwrap());
        limits.observe(&headers, true, now);
        assert_eq!(limits.reserve(now), Duration::from_secs(25));
        assert_eq!(
            limits.reserve(now + Duration::from_secs(25)),
            Duration::ZERO
        );
    }
}
