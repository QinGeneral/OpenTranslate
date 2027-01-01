"""Build an unpacked Chrome release with a directory-independent public ID."""
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

root = Path(__file__).resolve().parents[1]
manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
manifest["key"] = (root / "tools/release-key.b64").read_text().strip()
name = "OpenTranslate-" + manifest["version"]
out = root / "dist" / name
out.mkdir(parents=True, exist_ok=True)

files = {
    "LICENSE", "README.md", "manifest.json", "background.js", "shared.js",
    "content.css", "content.js", "input.js", "video.js", "video-audio.js", "video-stream.js",
    "options.js", "options.html", "popup.js", "popup.html", "ui.css",
    "pdf-viewer.js", "pdf-viewer.css", "pdf-viewer.html",
    "tools/start-whisper.command", "tools/setup-fast.py", "tools/whisper_server.py",
}
for folder in ("icons", "vendor", "tests"):
    for p in (root / folder).rglob("*"):
        if p.is_file() and not p.is_symlink() and not p.name.startswith(".") and "__pycache__" not in p.parts:
            if folder != "tests" or p.suffix == ".cjs":
                files.add(p.relative_to(root).as_posix())
for group in manifest["content_scripts"]:
    assert set(group["js"] + group["css"]) <= files
assert set(manifest["icons"].values()) <= files
assert "vendor/pdf.min.mjs" in files and "vendor/pdf.worker.min.mjs" in files


def contents(file):
    if file == "manifest.json":
        return (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode()
    return (root / file).read_bytes()


archive = out.parent / (name + ".zip")
with ZipFile(archive, "w") as z:
    for file in sorted(files):
        data = contents(file)
        target = out / file
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        mode = 0o755 if file.endswith(".command") else 0o644
        target.chmod(mode)
        info = ZipInfo(file, (2026, 1, 1, 0, 0, 0))
        info.external_attr = (0o100000 | mode) << 16
        z.writestr(info, data, compress_type=ZIP_DEFLATED)
with ZipFile(archive) as z:
    assert z.testzip() is None and files == set(z.namelist())
    for file in files:
        assert z.read(file) == contents(file) == (out / file).read_bytes(), file
print(f"{archive} · {len(files)} files · {archive.stat().st_size:,} bytes verified")
