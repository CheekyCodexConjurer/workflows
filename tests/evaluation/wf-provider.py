"""Private credential IPC to the A/B runner. Never invoke for a printed report."""
import json
import os
import sys
from urllib.parse import urlparse
import yaml  # Fora das dependencias do repositorio: exige PyYAML no interpretador passado em --python.

with open(sys.argv[1], encoding="utf-8") as source:
    config = yaml.safe_load(source)
model = config.get("model", {})
name = str(model.get("provider", ""))
if not name.startswith("custom:"):
    raise SystemExit("A/B needs an explicitly configured custom provider; no fallback")
chosen = next((p for p in config.get("custom_providers", [])
               if str(p.get("name", "")).lower() == name[7:].lower()), None)
if not chosen:
    raise SystemExit("Configured provider definition missing")
base = str(chosen.get("base_url", "")).rstrip("/")
if urlparse(base).scheme != "https" or base != str(model.get("base_url", "")).rstrip("/"):
    raise SystemExit("Provider URL differs from the configured model; refusing credentials")
key = str(chosen.get("api_key", "") or "")
if not key:
    key = os.environ.get(str(chosen.get("key_env", "")), "")
if not key:
    raise SystemExit("Configured provider credential missing")
print(json.dumps({"base": base, "key": key, "provider": name, "models": list(chosen.get("models", {}))}))
