"""Install optional local English → Chinese translation into this extension only."""
import hashlib
import io
from pathlib import Path
import subprocess
import sys
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parent.parent / ".ot-speech"
MODEL = "translate-en_zh-1_9"
SHA256 = "433e7c4f034d87fbe2353161e05f18646d7999452f801a4e1f0378522b9850ab"

if __name__ == "__main__":
    ROOT.mkdir(exist_ok=True)
    with urllib.request.urlopen(f"https://argos-net.com/v1/{MODEL}.argosmodel", timeout=90) as response:
        package = response.read()
    if hashlib.sha256(package).hexdigest() != SHA256:
        sys.exit("模型校验失败，未安装。请检查下载来源或模型版本。")
    subprocess.run([sys.executable, "-m", "pip", "install", "--only-binary=:all:", "--no-deps",
                    "--target", str(ROOT / "lib"), "--upgrade", "ctranslate2==4.6.0",
                    "sentencepiece==0.2.1", "PyYAML>=6,<7"], check=True)
    with zipfile.ZipFile(io.BytesIO(package)) as archive:
        for name in ["metadata.json", "README.md", "sentencepiece.model", "model/config.json",
                     "model/shared_vocabulary.json", "model/model.bin"]:
            archive.extract(f"{MODEL}/{name}", ROOT)
    print("英译中模型已安装。请重新启动本机 Whisper 服务。")
