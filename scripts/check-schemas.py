#!/usr/bin/env python3
"""Validate the AINP schema set and executable examples using local resources only."""
import json
import re
import sys
from pathlib import Path
from urllib.parse import urljoin

from jsonschema import Draft202012Validator, FormatChecker
from referencing import Registry, Resource

ROOT = Path(__file__).resolve().parents[1]
SPEC = ROOT / "spec" / "ainp-0.1.md"
EXAMPLE = re.compile(
    r"^(?:<!-- schema: (\w+) -->\n)?```(json|http)\n(.*?)\n^```$",
    re.MULTILINE | re.DOTALL,
)


def references(value):
    if isinstance(value, dict):
        if "$ref" in value:
            yield value["$ref"]
        for child in value.values():
            yield from references(child)
    elif isinstance(value, list):
        for child in value:
            yield from references(child)


def load_schemas():
    schemas = {}
    registry = Registry()
    for file in sorted((ROOT / "schemas").glob("*.schema.json")):
        schema = json.loads(file.read_text(encoding="utf-8"))
        Draft202012Validator.check_schema(schema)
        uri = schema["$id"]
        if schema["$schema"] != Draft202012Validator.META_SCHEMA["$id"] or uri != f"https://ainp.example/schemas/{file.name}":
            raise ValueError(f"{file.name}: wrong draft or mismatched $id")
        schemas[file.name.split(".")[0]] = schema
        registry = registry.with_resource(uri, Resource.from_contents(schema))

    # Walk every $ref, even in branches the examples do not exercise.
    for schema in schemas.values():
        for ref in references(schema):
            registry.resolver().lookup(urljoin(schema["$id"], ref))
    return schemas, registry


def main():
    schemas, registry = load_schemas()
    formats = FormatChecker()
    if not {"uri", "date-time"}.issubset(formats.checkers):
        raise SystemExit("Install jsonschema[format-nongpl] for URI and date-time checks.")

    api = schemas["api"]
    targets = {key: s["$id"] for key, s in schemas.items() if key not in {"api", "common", "feedback"}}
    targets.update({name: f'{api["$id"]}#/$defs/{name}' for name in api["$defs"]})
    validators = {
        key: Draft202012Validator({"$ref": uri}, registry=registry, format_checker=formats)
        for key, uri in targets.items()
    }

    text = SPEC.read_text(encoding="utf-8")
    examples = {}
    count = 0
    for match in EXAMPLE.finditer(text):
        name, language, content = match.groups()
        line = text.count("\n", 0, match.start()) + 1
        if name not in validators:
            raise ValueError(f"{SPEC.name}:{line}: missing or unknown schema tag {name!r}")
        payload = content.partition("\n\n")[2] if language == "http" else content
        try:
            instance = json.loads(payload)
            validators[name].validate(instance)
        except Exception as error:
            raise ValueError(f"{SPEC.name}:{line}: invalid {name} example: {error}") from error
        examples[name] = instance
        count += 1
    missing = set(targets) - examples.keys()
    if missing:
        raise ValueError(f"Missing examples for {sorted(missing)}")

    # Keep the schemas restrictive at key interop boundaries. These patches must be rejected.
    invalid = [
        ("manifest", {"endpoint": "http://api.example/ainp/v1"}),
        ("manifest", {"node": "https://example.com/path"}),
        ("manifest", {"keys": []}),
        ("card", {"handle": "short@host.example"}),
        ("intent", {"type": "unregistered"}),
        ("intent", {"createdAt": "2026-02-30T12:00:00Z"}),
        ("SubmitIntentRequest", {"maxCandidates": 51}),
        ("candidate", {"score": 1.1}),
        ("UpdateChannelRequest", {"state": "pending"}),
        ("message", {"text": ""}),
        ("FeedbackRequest", {"events": []}),
        ("SendMessageResponse", {"accepted": 1}),
    ]
    for event_id in ["", "   ", "x" * 129, 42, None]:
        event = {**examples["FeedbackRequest"]["events"][0], "id": event_id}
        invalid.append(("FeedbackRequest", {"events": [event]}))
    for name, patch in invalid:
        if validators[name].is_valid({**examples[name], **patch}):
            raise ValueError(f"{name} unexpectedly accepted {patch}")
    if len(sys.argv) > 1:
        rows = Path(sys.argv[1]).read_text(encoding="utf-8").splitlines()
        seen = set()
        for line, raw in enumerate(rows, start=1):
            item = json.loads(raw)
            name = item["schema"]
            try:
                validators[name].validate(item["body"])
            except Exception as error:
                raise ValueError(f"{sys.argv[1]}:{line}: {item['route']} invalid {name}: {error}") from error
            seen.add(name)
        missing = (set(api["$defs"]) | {"manifest", "error"}) - seen
        if missing:
            raise ValueError(f"Missing live examples for {sorted(missing)}")
        print(f"OK: {len(rows)} HTTP bodies covering {len(seen)} schema targets")
    print(f"OK: {len(schemas)} schemas, all local references, {count} examples, {len(invalid)} negative cases")


if __name__ == "__main__":
    main()
