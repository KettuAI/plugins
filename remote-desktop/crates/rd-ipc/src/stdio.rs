//! Line-delimited JSON stdio transport (`stdin` reader & synchronized `stdout` writer).

use rd_protocol::{HostStdioMessage, PluginStdioMessage};
use std::io::{self, Write};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::mpsc;

/// Maximum stdio JSON line length accepted from the host (1 MiB).
const MAX_STDIO_LINE_BYTES: usize = 1024 * 1024;

/// Thread-safe, flush-on-write JSON line emitter for `stdout`.
#[derive(Clone, Default)]
pub struct StdioWriter {
    lock: Arc<Mutex<()>>,
}

impl StdioWriter {
    pub fn new() -> Self {
        Self {
            lock: Arc::new(Mutex::new(())),
        }
    }

    /// Serializes a `PluginStdioMessage` as a single `\n`-terminated UTF-8 JSON line and flushes.
    pub fn send(&self, msg: &PluginStdioMessage) -> io::Result<()> {
        let mut line = serde_json::to_string(msg)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
        line.push('\n');
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut stdout = io::stdout().lock();
        stdout.write_all(line.as_bytes())?;
        stdout.flush()
    }
}

/// Spawns an async reader on `stdin` that parses incoming `HostStdioMessage` JSON lines.
/// Returns a channel receiver that closes on EOF (signaling graceful shutdown).
pub fn read_stdio_lines() -> mpsc::Receiver<HostStdioMessage> {
    let (tx, rx) = mpsc::channel::<HostStdioMessage>(128);
    tokio::spawn(async move {
        let stdin = tokio::io::stdin();
        let mut reader = BufReader::new(stdin);
        let mut line_buf = Vec::with_capacity(4096);
        loop {
            line_buf.clear();
            match reader.read_until(b'\n', &mut line_buf).await {
                Ok(0) => break, // EOF
                Ok(_) => {
                    if line_buf.len() > MAX_STDIO_LINE_BYTES {
                        continue;
                    }
                    let trimmed = std::str::from_utf8(&line_buf)
                        .ok()
                        .map(|s| s.trim())
                        .unwrap_or("");
                    if trimmed.is_empty() {
                        continue;
                    }
                    match serde_json::from_str::<HostStdioMessage>(trimmed) {
                        Ok(msg) => {
                            let is_quit = matches!(msg, HostStdioMessage::Quit);
                            if tx.send(msg).await.is_err() || is_quit {
                                break;
                            }
                        }
                        Err(err) => {
                            eprintln!("[kettu-remote-desktop] ignoring malformed stdio JSON: {err}");
                        }
                    }
                }
                Err(_) => break,
            }
        }
    });
    rx
}
