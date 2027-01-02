## What changed

- 

## How it was checked

- [ ] `blood check` and `blood lint`
- [ ] `blood test`
- [ ] `./bloodfront verify examples/defilade_fixture`
- [ ] `./bloodfront sim examples/defilade_fixture --ticks 1200 --metrics json`
- [ ] `./scripts/build-wasm.sh` and `bun run build` in `hosts/web` (if `hosts/web` or ABI changed)

## Replay hashes

- [ ] Replay hashes did not change.
- [ ] Replay hashes changed (run `./scripts/check-golden.sh --update` and explain why below):
