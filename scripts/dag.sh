#!/usr/bin/env bash
# Automated module DAG & engine purity check for Bloodfront.
# Verifies:
#   1. All workspace package dependencies point strictly downward in the layer DAG.
#   2. Pure engine packages declare `caps: []` and never reference OS/network/clock std APIs.
#   3. `engine/*` never imports `examples/*`, `hosts/*`, or `tools/*`.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

python3 - <<'PY'
import pathlib, re, sys

root = pathlib.Path(".")

# Strict architectural layers (lower number = lower layer; deps must have strictly lower layer)
LAYER = {
    "bfcore": 0,
    "bfsim": 1,
    "bforbital": 1,
    "bfground": 2,
    "bfspace": 2,
    "bfgalaxy": 3,
    "bfrender": 4,
    "bfui": 4,
    "bfaudio": 4,
    "bfqa": 5,
    "bfnative": 6,
    "bfweb": 6,
    "bfcli": 7,
}

PURE_ENGINE = {"bfcore", "bfsim", "bforbital", "bfground", "bfspace", "bfgalaxy", "bfrender", "bfui", "bfaudio", "bfqa"}
EXTERNAL_BLOOD_PKGS = {"gpu", "audio", "audio.sfx", "image"}

errors = []
manifests = sorted(root.glob("**/package.blood"))
manifests = [m for m in manifests if "target" not in m.parts and "node_modules" not in m.parts]

packages = {}
for m in manifests:
    text = m.read_text()
    nm = re.search(r'name:\s*"([^"]+)"', text)
    if not nm:
        errors.append(f"{m}: missing package name")
        continue
    name = nm.group(1)
    rel = str(m.parent)
    layer = LAYER.get(name, 8 if rel.startswith("examples/") else None)
    if layer is None:
        errors.append(f"{m}: package '{name}' is not assigned a layer in scripts/dag.sh")
        continue

    # Parse direct deps (excluding test_deps block)
    deps_block = text.split("test_deps:")[0]
    deps = re.findall(r'Dep\s*\{\s*name:\s*"([^"]+)"', deps_block)
    packages[name] = (rel, layer, deps)

    # Check top-level package `caps: []` on pure engine layers (never match Dep { caps: [] })
    if name in PURE_ENGINE:
        # Remove nested Dep { ... } blocks and test_caps before inspecting top-level caps
        stripped = re.sub(r'Dep\s*\{[^}]*\}', '', text)
        stripped = re.sub(r'\btest_caps\s*:\s*\[[^\]]*\]', '', stripped)
        caps_matches = re.findall(r'\bcaps\s*:\s*\[([^\]]*)\]', stripped)
        if not caps_matches:
            errors.append(f"{m}: pure engine package '{name}' is missing top-level `caps: []`")
        else:
            for c in caps_matches:
                if c.strip() != "":
                    errors.append(f"{m}: pure engine package '{name}' declares forbidden capabilities `caps: [{c.strip()}]`")

    # Verify strict downward DAG
    for dep in deps:
        if dep in EXTERNAL_BLOOD_PKGS:
            continue
        dep_layer = LAYER.get(dep, 8)
        if dep_layer >= layer:
            errors.append(f"DAG violation: {name} (layer {layer}, {rel}) depends on {dep} (layer {dep_layer})")
        if rel.startswith("engine/") and dep_layer >= 6:
            errors.append(f"Layer violation: engine package {name} imports host/tool/example '{dep}'")

# Check pure engine .blood sources for forbidden std OS/net/time/host/tool code references
forbidden_re = re.compile(r'\bstd\.(sys|os|perf|time|net)\b|\b(bfcli|bfweb|bfnative)\.')
for name, (rel, layer, _) in packages.items():
    if name not in PURE_ENGINE:
        continue
    for src in sorted((root / rel).glob("*.blood")):
        if src.name == "package.blood" or src.name.endswith("_tests.blood"):
            continue
        for lineno, line in enumerate(src.read_text().splitlines(), 1):
            code = line.split("//")[0]
            m = forbidden_re.search(code)
            if m:
                errors.append(f"Purity violation: {src}:{lineno} references '{m.group(0)}' inside pure package '{name}'")

if errors:
    print("DAG CHECK FAILED:", file=sys.stderr)
    for e in errors:
        print(f"  - {e}", file=sys.stderr)
    sys.exit(1)

print(f"dag ok: {len(packages)} workspace packages verified across strict acyclic layers")
PY
