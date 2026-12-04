use base64::Engine;
use phoenix_rise_events::{PhoenixLogInstruction, parse_with_errors};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
struct Input { records: Vec<Record> }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record { label: String, accepted: bool, signature: String, inner_instructions: Vec<Inner> }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Inner { program_id: String, data_base64: String, top_level_index: usize, stack_height: usize }
fn exact_numbers(value: Value) -> Value {
    match value {
        Value::Number(number) => Value::String(number.to_string()),
        Value::Array(values) => Value::Array(values.into_iter().map(exact_numbers).collect()),
        Value::Object(values) => Value::Object(values.into_iter().map(|(key,value)| (key,exact_numbers(value))).collect()),
        other => other,
    }
}
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let path = std::env::args_os().nth(1).ok_or("Expected capability fixture path")?;
    let input: Input = serde_json::from_reader(std::fs::File::open(path)?)?;
    let mut rows = Vec::new();
    for record in input.records.into_iter().filter(|record| record.accepted) {
        let mut bytes = Vec::new();
        for instruction in record.inner_instructions {
            if instruction.program_id != "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih" { continue; }
            // The local experiment submits one direct instruction. Nested Phoenix calls require the full ancestry parser.
            if instruction.top_level_index != 0 || instruction.stack_height != 2 { return Err("Unexpected CPI ancestry".into()); }
            bytes.push(base64::engine::general_purpose::STANDARD.decode(instruction.data_base64)?);
        }
        let instructions = bytes.iter().filter_map(|data| PhoenixLogInstruction::from_instruction_data(data));
        let parsed = parse_with_errors(instructions);
        if !parsed.failures.is_empty() || !parsed.skipped_event_bytes.is_empty() { return Err(format!("Incomplete official event decode for {}", record.label).into()); }
        if ["delegate-entry", "delegate-reduce-only-reduction", "delegate-reduce-only-close"].contains(&record.label.as_str()) && parsed.events.is_empty() {
            return Err("No events for an executed order".into());
        }
        for (ordinal, event) in parsed.events.into_iter().enumerate() {
            rows.push(json!({ "scope": "LOCAL_LITESVM_ONLY", "label": record.label, "signature": record.signature,
                "instructionPath": [0], "eventOrdinal": ordinal, "event": exact_numbers(serde_json::to_value(event)?) }));
        }
    }
    println!("{}", serde_json::to_string_pretty(&rows)?);
    Ok(())
}
