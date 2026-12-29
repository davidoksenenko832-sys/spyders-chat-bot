from getpass import getpass
from pathlib import Path
from queue import Empty, Queue
import re
import secrets
import shutil
import subprocess
import sys
from threading import Thread
from time import monotonic


ROOT = Path(__file__).resolve().parent
PORT = 8080
TUNNEL_URL_PATTERN = re.compile(r"https://[a-zA-Z0-9-]+\.trycloudflare\.com")


def ask_value(label, *, secret=False, default=None):
    while True:
        suffix = f" [{default}]" if default is not None else ""
        value = (getpass if secret else input)(f"{label}{suffix}: ").strip()
        if not value and default is not None:
            return default
        if value:
            return value
        print("This value is required.")


def valid_admin_ids(value):
    ids = [item.strip() for item in value.split(",")]
    return bool(ids) and all(item.isdigit() for item in ids)


def valid_group_id(value):
    return value.startswith("-") and value[1:].isdigit()


def read_tunnel_output(process, output_queue):
    if process.stdout is None:
        return
    for line in process.stdout:
        output_queue.put(line.rstrip())


def start_tunnel(cloudflared):
    process = subprocess.Popen(
        [cloudflared, "tunnel", "--url", f"http://127.0.0.1:{PORT}"],
        cwd=ROOT,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
    )
    output_queue = Queue()
    reader = Thread(target=read_tunnel_output, args=(process, output_queue), daemon=True)
    reader.start()
    deadline = monotonic() + 60

    while monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError("cloudflared exited before creating a tunnel.")
        try:
            line = output_queue.get(timeout=0.5)
        except Empty:
            continue
        print(line)
        match = TUNNEL_URL_PATTERN.search(line)
        if match:
            return process, match.group(0)

    stop_process(process)
    raise RuntimeError("Timed out waiting for a Cloudflare HTTPS tunnel URL.")


def write_env_file(values):
    env_path = ROOT / ".env"
    if env_path.exists():
        answer = input("A .env already exists. Replace it? [y/N]: ").strip().lower()
        if answer not in {"y", "yes"}:
            raise RuntimeError("Cancelled; existing .env was left unchanged.")

    contents = "\n".join(f"{key}={value}" for key, value in values.items()) + "\n"
    env_path.write_text(contents, encoding="utf-8")
    try:
        env_path.chmod(0o600)
    except OSError:
        pass
    return env_path


def stop_process(process):
    if process is None or process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=10)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


def main():
    node = shutil.which("node")
    cloudflared = shutil.which("cloudflared")
    if node is None:
        print("Install Node.js 22 or later, then run this script again.")
        return 1
    if cloudflared is None:
        print("Install cloudflared and make sure it is available on PATH.")
        print("Cloudflare Tunnel installation: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/")
        return 1

    try:
        version = subprocess.run(
            [node, "--version"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=False,
        )
        match = re.fullmatch(r"v?(\d+)\.\d+\.\d+", version.stdout.strip())
        if version.returncode != 0 or match is None or int(match.group(1)) < 22:
            print(f"Node.js 22 or later is required; found {version.stdout.strip() or 'unknown version'}.")
            return 1

        bot_token = ask_value("Telegram bot token from @BotFather", secret=True)
        gemini_key = ask_value("Gemini API key", secret=True)
        while True:
            admin_ids = ask_value("Your Telegram numeric user ID(s), comma-separated")
            if valid_admin_ids(admin_ids):
                break
            print("Enter numeric Telegram user IDs separated by commas.")
        while True:
            moderation_chat_id = ask_value("Moderation group ID (negative, usually starts with -100)")
            if valid_group_id(moderation_chat_id):
                break
            print("Enter the negative numeric ID of your Telegram group.")

        print("Starting the temporary HTTPS tunnel...")
        tunnel_process, tunnel_url = start_tunnel(cloudflared)
        webhook_secret = secrets.token_urlsafe(32)
        values = {
            "BOT_TOKEN": bot_token,
            "ADMIN_IDS": admin_ids,
            "MODERATION_CHAT_ID": moderation_chat_id,
            "WEBHOOK_URL": f"{tunnel_url}/telegram/webhook",
            "WEBHOOK_SECRET": webhook_secret,
            "PORT": str(PORT),
            "BOT_NAME": "Помощник ЖК",
            "WELCOME_TEXT": "",
            "GEMINI_API_KEY": gemini_key,
            "GEMINI_MODEL": "gemini-3.5-flash-lite",
            "HF_SPACE_API_URL": "",
            "HF_TOKEN": "",
            "INTEGRATION_API_TOKEN": "",
            "IRIS_BOT_URL": "",
            "IRIS_BOT_ID": "",
            "IRIS_API_TOKEN": "",
        }
        write_env_file(values)
        print(f"Local settings saved to {ROOT / '.env'}")
        print("Starting the bot. Keep this window open while testing; press Ctrl+C to stop.")
        return subprocess.run(
            [node, "--env-file-if-exists=.env", "src/index.js"],
            cwd=ROOT,
            check=False,
        ).returncode
    except (KeyboardInterrupt, EOFError):
        print("\nSetup stopped.")
        return 130
    except (OSError, RuntimeError) as error:
        print(f"Setup failed: {error}")
        return 1
    finally:
        stop_process(locals().get("tunnel_process"))


if __name__ == "__main__":
    sys.exit(main())
