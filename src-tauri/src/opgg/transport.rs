use crate::riot::Issue;
use reqwest::{Client, Response, StatusCode, header::HeaderValue};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

const URL: &str = "https://mcp-api.op.gg/mcp";
const VERSION: &str = "2025-06-18";
const SESSION: &str = "mcp-session-id";

pub(super) struct Transport {
    client: Client,
    session: Option<HeaderValue>,
    next_id: u64,
    pause: Option<Instant>,
}

impl Transport {
    pub fn new(client: Client) -> Self {
        Self {
            client,
            session: None,
            next_id: 0,
            pause: None,
        }
    }

    async fn post(&mut self, message: Value) -> Result<Response, Issue> {
        let _timer = crate::metrics::OP_GG.start();
        let mut request = self
            .client
            .post(URL)
            .header("Accept", "application/json, text/event-stream")
            .header("MCP-Protocol-Version", VERSION)
            .json(&message);
        if let Some(session) = &self.session {
            request = request.header(SESSION, session);
        }
        let response = request.send().await.map_err(|_| Issue::Unavailable)?;
        if response.status() == StatusCode::TOO_MANY_REQUESTS {
            let seconds = response
                .headers()
                .get("retry-after")
                .and_then(|v| v.to_str().ok()?.parse::<u64>().ok())
                .unwrap_or(60);
            self.pause = Some(Instant::now() + Duration::from_secs(seconds.clamp(1, 86400)));
            return Err(Issue::RateLimited);
        }
        Ok(response)
    }

    async fn initialize(&mut self) -> Result<(), Issue> {
        self.session = None;
        self.next_id += 1;
        let response = self
            .post(json!({
                "jsonrpc":"2.0","id":self.next_id,"method":"initialize",
                "params":{"protocolVersion":VERSION,"capabilities":{},
                    "clientInfo":{"name":"LoL Dozor","version":env!("CARGO_PKG_VERSION")}}
            }))
            .await?;
        let session = response.headers().get(SESSION).cloned();
        if result(response, self.next_id).await?["protocolVersion"] != VERSION {
            return Err(Issue::Unavailable);
        }
        self.session = session;
        let initialized = self
            .post(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
            .await;
        if !initialized.as_ref().is_ok_and(|r| r.status().is_success()) {
            self.session = None;
            return Err(initialized.err().unwrap_or(Issue::Unavailable));
        }
        Ok(())
    }

    pub async fn call(&mut self, name: &str, mut arguments: Value) -> Result<String, Issue> {
        if self.pause.is_some_and(|until| until > Instant::now()) {
            return Err(Issue::RateLimited);
        }
        arguments["client_app"] = json!(concat!("LoL Dozor/", env!("CARGO_PKG_VERSION")));
        for attempt in 0..2 {
            if self.session.is_none() {
                self.initialize().await?;
            }
            self.next_id += 1;
            let response = self
                .post(json!({
                    "jsonrpc":"2.0","id":self.next_id,"method":"tools/call",
                    "params":{"name":name,"arguments":arguments}
                }))
                .await?;
            if response.status() == StatusCode::NOT_FOUND && attempt == 0 {
                self.session = None;
                continue;
            }
            let data = result(response, self.next_id).await?;
            if data["isError"] == true {
                return Err(Issue::Unavailable);
            }
            return data["content"][0]["text"]
                .as_str()
                .map(str::to_owned)
                .ok_or(Issue::Unavailable);
        }
        Err(Issue::Unavailable)
    }
}

// OP.GG returns either a JSON-RPC response or a message on a Streamable HTTP event stream.
async fn result(mut response: Response, id: u64) -> Result<Value, Issue> {
    if !response.status().is_success() {
        return Err(Issue::Unavailable);
    }
    let stream = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.starts_with("text/event-stream"));
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| Issue::Unavailable)? {
        if bytes.len() + chunk.len() > 2_000_000 {
            return Err(Issue::Unavailable);
        }
        bytes.extend_from_slice(&chunk);
        if stream
            && let Ok(text) = std::str::from_utf8(&bytes)
            && let Some(message) = event(text, id)
        {
            return unpack(message, id);
        }
    }
    unpack(
        serde_json::from_slice(&bytes).map_err(|_| Issue::Unavailable)?,
        id,
    )
}

fn event(text: &str, id: u64) -> Option<Value> {
    text.replace("\r\n", "\n").split("\n\n").find_map(|block| {
        let data = block
            .lines()
            .filter_map(|line| line.strip_prefix("data:"))
            .collect::<Vec<_>>()
            .join("\n");
        let value: Value = serde_json::from_str(&data).ok()?;
        (value["id"] == id).then_some(value)
    })
}

fn unpack(mut message: Value, id: u64) -> Result<Value, Issue> {
    if message["id"] != id || message["jsonrpc"] != "2.0" {
        return Err(Issue::Unavailable);
    }
    if let Some(error) = message["error"]["message"].as_str() {
        return Err(match error {
            "Summoner not found" | "Invalid position or champion specified" => Issue::NotFound,
            _ => Issue::Unavailable,
        });
    }
    message
        .get_mut("result")
        .map(Value::take)
        .ok_or(Issue::Unavailable)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ignores_events_for_other_calls_and_handles_split_data() {
        let body = "data: {\"id\":9}\r\n\r\nevent: message\r\ndata: {\"jsonrpc\":\"2.0\",\r\ndata: \"id\":2,\"result\":42}\r\n\r\n";
        assert_eq!(unpack(event(body, 2).unwrap(), 2), Ok(json!(42)));
        assert!(event(body, 3).is_none());
        assert_eq!(
            unpack(
                json!({"jsonrpc":"2.0","id":2,"error":{"message":"Summoner not found"}}),
                2
            ),
            Err(Issue::NotFound)
        );
    }
}
