from pathlib import Path
import re
import shutil
import subprocess
import sys


ROOT = Path(__file__).resolve().parent


def main():
    node = shutil.which("node")
    if node is None:
        print("Node.js 22 or later is required. Install it, then run this script again.")
        return 1

    version_result = subprocess.run(
        [node, "--version"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
    match = re.fullmatch(r"v?(\d+)\.\d+\.\d+", version_result.stdout.strip())
    if version_result.returncode != 0 or match is None:
        print("Could not determine the installed Node.js version.")
        return 1
    if int(match.group(1)) < 22:
        print(f"Node.js 22 or later is required; found {version_result.stdout.strip()}.")
        return 1

    if not (ROOT / ".env").is_file():
        print("Missing .env. Copy .env.example to .env and fill in the required settings.")
        return 1

    try:
        return subprocess.run(
            [node, "--env-file-if-exists=.env", "src/index.js"],
            cwd=ROOT,
            check=False,
        ).returncode
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    sys.exit(main())
