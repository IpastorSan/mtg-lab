//! JSON-RPC 2.0, and the framing that carries it.
//!
//! One message per line, **LF only**. A record ends at the next `\n` byte and
//! nowhere else: not at `\r` on its own, not at `U+2028` or `U+2029`, both of
//! which are ordinary characters inside a JSON string and both of which generic
//! line readers split on (the pi RPC doc spells the trap out, and
//! `packages/engine-client` carries the matching warning for Node's
//! `readline`). A trailing `\r` is stripped so a client that sends CRLF is
//! understood, and a blank line is skipped rather than answered.
//!
//! # Errors are data
//!
//! JSON-RPC wants a number in `code`, but a number is not what a pilot reads.
//! Every failure therefore carries both: the number for the protocol, and
//! `data.code` — `illegal_decision`, `unknown_game`, `invalid_card`,
//! `unsupported_card` — plus a `message` written to be read by whoever has to
//! decide what to do next. Nothing is ever a panic and nothing ever closes the
//! connection; an LLM that answers with an id that does not exist is the normal
//! case, not an exceptional one.
//!
//! # Rust idiom this module leans on: `Result` all the way to the edge
//!
//! Every method returns `Result<Value, BridgeError>` and exactly one place —
//! [`Response::from`] — turns an error into a message on the wire. There is no
//! early `exit`, no `unwrap` on input and no error that can escape without
//! becoming a reply, which is what makes "the server never dies" a property of
//! the types rather than a promise in a comment.
//!
//! # A result is serialised twice, and that is fine
//!
//! A method builds a [`Value`] and this module turns it into a string, so every
//! reply is walked twice; `serde_json::value::RawValue` would make it once.
//! Measured before believing it (MTG-42): one whole fixture game is 512
//! `advance` calls and 234 kB of JSON, of which the string pass is 0.37 ms —
//! 0.7 µs a call, and 16% of the bridge's own 2.3 ms. `RawValue` could take
//! about half of that, off a path whose other end is a language model answering
//! in seconds. Not worth the `Value` going away from every method signature, so
//! it has not been done.

use std::io::{self, BufRead, Write};

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The only JSON-RPC version this bridge speaks.
pub const VERSION: &str = "2.0";

/// One call from a client.
#[derive(Debug, Clone, Deserialize)]
pub struct Request {
    /// Must be `"2.0"`; absent is tolerated, anything else is refused.
    #[serde(default)]
    pub jsonrpc: Option<String>,
    /// What the response is correlated by. Absent means a notification, which
    /// is answered with silence.
    #[serde(default)]
    pub id: Option<Value>,
    /// The method name, as `docs/plan.md` spells it: `new_game`, `load_cards`.
    pub method: String,
    /// Its arguments, an object whose fields are camelCase.
    #[serde(default)]
    pub params: Value,
}

/// One reply.
///
/// `result` and `error` are exclusive, which the constructors below are the only
/// way to build.
#[derive(Debug, Clone, Serialize)]
pub struct Response {
    /// Always [`VERSION`].
    pub jsonrpc: &'static str,
    /// The id of the request this answers; `null` when it could not be read.
    pub id: Value,
    /// What the method returned.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    /// Why it did not.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ErrorObject>,
}

impl Response {
    /// A successful reply to the request with this id.
    #[must_use]
    pub const fn ok(id: Value, result: Value) -> Self {
        Self { jsonrpc: VERSION, id, result: Some(result), error: None }
    }

    /// A failed reply to the request with this id.
    #[must_use]
    pub fn failed(id: Value, error: &BridgeError) -> Self {
        Self {
            jsonrpc: VERSION,
            id,
            result: None,
            error: Some(ErrorObject {
                code: error.code.number(),
                message: error.message.clone(),
                data: Some(serde_json::json!({ "code": error.code.name() })),
            }),
        }
    }
}

/// The `error` member of a failed response.
#[derive(Debug, Clone, Serialize)]
pub struct ErrorObject {
    /// The JSON-RPC number.
    pub code: i32,
    /// A sentence the caller can act on.
    pub message: String,
    /// `{ "code": "illegal_decision" }` — the name that names the number.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

/// Every way a call can fail, as a number and a name.
///
/// The first five are JSON-RPC's own; the rest are this bridge's, in the
/// implementation-defined `-32000..=-32099` range the specification reserves for
/// exactly this.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorCode {
    /// The line was not JSON.
    ParseError,
    /// It was JSON, but not a request.
    InvalidRequest,
    /// No such method.
    MethodNotFound,
    /// The params did not fit the method.
    InvalidParams,
    /// The bridge itself broke.
    Internal,
    /// The decision does not answer the question that was asked.
    IllegalDecision,
    /// No game by that id; it was never opened, was closed, or died.
    UnknownGame,
    /// A card file will not load.
    InvalidCard,
    /// A card loads but the engine cannot play it.
    UnsupportedCard,
}

impl ErrorCode {
    /// The JSON-RPC number.
    #[must_use]
    pub const fn number(self) -> i32 {
        match self {
            Self::ParseError => -32700,
            Self::InvalidRequest => -32600,
            Self::MethodNotFound => -32601,
            Self::InvalidParams => -32602,
            Self::Internal => -32603,
            Self::IllegalDecision => -32000,
            Self::UnknownGame => -32001,
            Self::InvalidCard => -32002,
            Self::UnsupportedCard => -32003,
        }
    }

    /// The name a client matches on, carried in `data.code`.
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::ParseError => "parse_error",
            Self::InvalidRequest => "invalid_request",
            Self::MethodNotFound => "method_not_found",
            Self::InvalidParams => "invalid_params",
            Self::Internal => "internal_error",
            Self::IllegalDecision => "illegal_decision",
            Self::UnknownGame => "unknown_game",
            Self::InvalidCard => "invalid_card",
            Self::UnsupportedCard => "unsupported_card",
        }
    }
}

/// A failure, on its way to becoming an [`ErrorObject`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BridgeError {
    /// Which kind.
    pub code: ErrorCode,
    /// Why, in a sentence.
    pub message: String,
}

impl BridgeError {
    /// A failure of this kind, with this explanation.
    #[must_use]
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
}

/// Read one LF-terminated record, or `None` at the end of the stream.
///
/// The `\n` is dropped and so is a `\r` in front of it; everything else — a lone
/// `\r`, a `U+2028`, a tab — is content and is returned as it came.
///
/// # Errors
///
/// Only what the underlying reader raises. Bytes that are not UTF-8 are *not* an
/// error here: the record is returned lossily so the caller can answer it with
/// [`ErrorCode::ParseError`] and carry on reading, which it could not do if the
/// framing gave up mid-stream.
pub fn read_record(input: &mut impl BufRead) -> io::Result<Option<String>> {
    let mut bytes = Vec::new();
    if input.read_until(b'\n', &mut bytes)? == 0 {
        return Ok(None);
    }
    if bytes.last() == Some(&b'\n') {
        bytes.pop();
    }
    if bytes.last() == Some(&b'\r') {
        bytes.pop();
    }
    // The normal case takes the bytes as they are; only a record that is not
    // UTF-8 pays for a copy, and it pays it on the way to a parse error.
    Ok(Some(
        String::from_utf8(bytes)
            .unwrap_or_else(|error| String::from_utf8_lossy(error.as_bytes()).into_owned()),
    ))
}

/// Write one record and flush it, so the caller is never left waiting on a
/// buffer.
///
/// # Errors
///
/// What the underlying writer raises, plus a serialisation failure — which
/// cannot happen for a [`Response`], whose every field is plain JSON already.
pub fn write_record(output: &mut impl Write, response: &Response) -> io::Result<()> {
    let line = serde_json::to_string(response)?;
    // `serde_json` escapes every control character, so the only `\n` in this
    // string is the one added next: one record really is one line.
    output.write_all(line.as_bytes())?;
    output.write_all(b"\n")?;
    output.flush()
}

#[cfg(test)]
mod tests {
    use super::{BridgeError, ErrorCode, Request, Response, read_record, write_record};

    /// Read every record a chunk of input holds.
    fn records(input: &str) -> Vec<String> {
        let mut reader = input.as_bytes();
        let mut out = Vec::new();
        while let Some(record) = read_record(&mut reader).expect("a slice never fails to read") {
            out.push(record);
        }
        out
    }

    #[test]
    fn a_record_ends_at_a_line_feed_and_nowhere_else() {
        assert_eq!(records("a\nb\n"), ["a", "b"]);
        assert_eq!(records("a\r\nb\n"), ["a", "b"], "a trailing CR is stripped");
        assert_eq!(records("a\nb"), ["a", "b"], "the last record needs no newline");
        assert_eq!(records(""), Vec::<String>::new());
    }

    #[test]
    fn the_unicode_separators_are_content_not_framing() {
        // This is the whole reason the client may not use `readline`: both of
        // these are legal, unescaped, inside a JSON string.
        let line = "{\"text\":\"one\u{2028}two\u{2029}three\"}";
        assert_eq!(records(&format!("{line}\n")), [line]);
    }

    #[test]
    fn a_response_carries_the_code_by_name_as_well_as_by_number() {
        let error = BridgeError::new(ErrorCode::UnknownGame, "no game `game-9`");
        let response = Response::failed(serde_json::json!(7), &error);
        let mut out = Vec::new();
        write_record(&mut out, &response).expect("a vec never fails to write");
        let written = String::from_utf8(out).expect("the response is UTF-8");

        assert!(written.ends_with('\n'), "{written}");
        assert_eq!(written.matches('\n').count(), 1, "one record is one line: {written}");
        let parsed: serde_json::Value =
            serde_json::from_str(&written).expect("the response is JSON");
        assert_eq!(parsed["jsonrpc"], "2.0");
        assert_eq!(parsed["id"], 7);
        assert_eq!(parsed["error"]["code"], -32001);
        assert_eq!(parsed["error"]["data"]["code"], "unknown_game");
        assert_eq!(parsed["error"]["message"], "no game `game-9`");
        assert!(parsed.get("result").is_none(), "an error carries no result");
    }

    #[test]
    fn a_request_without_an_id_is_a_notification() {
        let request: Request =
            serde_json::from_str(r#"{"jsonrpc":"2.0","method":"schema"}"#).expect("it parses");
        assert!(request.id.is_none());
        assert!(request.params.is_null(), "missing params read as null, not as an error");
    }
}
