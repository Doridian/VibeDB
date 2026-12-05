# VibeDB

A desktop database builder in the spirit of the classic late-90s desktop database tools: tables, relationships,
queries, forms, reports and VBA-style code, all in one file, with a Windows 98 look.

VibeDB uses [VibeBasic](https://github.com/Stigern/VibeBasic) (MIT) as its language engine and UI toolkit. It is
included as a git submodule in `vendor/vibebasic`:

```bash
git clone --recurse-submodules git@github.com:Doridian/VibeDB.git
# or, in an existing clone:
git submodule update --init
```

Status: early. Phase 0 (the skeleton) is done; see [docs/PLAN.md](docs/PLAN.md). To build and run it, see
[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## License

MIT, see [LICENSE](LICENSE). VibeBasic in `vendor/vibebasic` keeps its own MIT license.
