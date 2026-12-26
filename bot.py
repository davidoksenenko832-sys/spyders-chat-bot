from __future__ import annotations

import asyncio
import copy
import hashlib
import html
import json
import logging
import os
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from aiogram import Bot, Dispatcher, F
from aiogram.client.default import DefaultBotProperties
from aiogram.enums import ChatType, ParseMode
from aiogram.exceptions import TelegramAPIError
from aiogram.filters import Command, CommandObject
from aiogram.types import Message
from aiogram.webhook.aiohttp_server import SimpleRequestHandler, setup_application
from aiohttp import web
from dotenv import load_dotenv

from gemini_worker import GeminiWorker, WorkerResult

load_dotenv()
logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
)
logger = logging.getLogger("spyders_chat")


def _required_env(name: str) -> str:
    value = os.getenv(name, "").strip()
    if not value:
        raise RuntimeError(f"Required environment variable {name} is missing")
    return value


def _non_negative_int(name: str, default: int) -> int:
    raw = os.getenv(name, str(default)).strip()
    try:
        value = int(raw)
    except ValueError as exc:
        raise RuntimeError(f"{name} must be an integer") from exc
    if value < 0:
        raise RuntimeError(f"{name} must not be negative")
    return value


def _admin_ids() -> set[int]:
    raw = os.getenv("ADMIN_IDS", "").strip()
    if not raw:
        return set()
    try:
        return {int(item.strip()) for item in raw.split(",") if item.strip()}
    except ValueError as exc:
        raise RuntimeError("ADMIN_IDS must be a comma-separated list of integers") from exc


BOT_TOKEN = _required_env("BOT_TOKEN")
ADMIN_IDS = _admin_ids()
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
GEMINI_DAILY_CAP = _non_negative_int("GEMINI_DAILY_CAP", 100)
SYSTEM_TTL_SEC = _non_negative_int("SYSTEM_TTL_SEC", 60)
STATE_PATH = Path("state.json")
RENDER_EXTERNAL_URL = os.getenv("RENDER_EXTERNAL_URL", "").strip().rstrip("/")
PORT = _non_negative_int("PORT", 10000)
if PORT == 0:
    raise RuntimeError("PORT must be greater than zero")
BOT_WEBHOOK_SECRET = hashlib.sha256(BOT_TOKEN.encode("utf-8")).hexdigest()[:40]
BOT_WEBHOOK_PATH = f"/telegram/{BOT_WEBHOOK_SECRET}"
MAX_DEFERRED_RETRIES = 5
SYSTEM_SWEEP_INTERVAL_SEC = 15
DEDUPE_RETENTION_SEC = 30 * 24 * 60 * 60


def _empty_state() -> dict[str, Any]:
    return {
        "messages": {"system": [], "flagged": []},
        "dedupe": {},
        "deferred": [],
        "budget": {"utc_date": _utc_date(), "used_today": 0},
    }


def _utc_date() -> str:
    return datetime.now(timezone.utc).date().isoformat()


class StateStore:
    def __init__(self, path: Path) -> None:
        self.path = path
        self._lock = asyncio.Lock()
        self._data = _empty_state()

    def load(self) -> None:
        if not self.path.exists():
            self._save_unlocked()
            return
        try:
            loaded = json.loads(self.path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            raise RuntimeError(f"{self.path} contains invalid JSON") from exc
        if not isinstance(loaded, dict):
            raise RuntimeError(f"{self.path} must contain a JSON object")
        defaults = _empty_state()
        for key, value in defaults.items():
            loaded.setdefault(key, value)
        if not isinstance(loaded["messages"], dict):
            raise RuntimeError("state.json messages must be an object")
        loaded["messages"].setdefault("system", [])
        loaded["messages"].setdefault("flagged", [])
        if not isinstance(loaded["dedupe"], dict) or not isinstance(
            loaded["deferred"], list
        ):
            raise RuntimeError("state.json has an invalid dedupe or deferred section")
        if not isinstance(loaded["budget"], dict):
            raise RuntimeError("state.json budget must be an object")
        loaded["budget"].setdefault("utc_date", _utc_date())
        loaded["budget"].setdefault("used_today", 0)
        self._data = loaded
        self._save_unlocked()

    def _save_unlocked(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = self.path.with_name(f"{self.path.name}.tmp")
        tmp_path.write_text(
            json.dumps(self._data, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )
        tmp_path.replace(self.path)

    async def record_text(self, text: str) -> tuple[str, int, bool]:
        normalized = " ".join(text.casefold().split())
        digest = hashlib.sha256(normalized.encode("utf-8")).hexdigest()
        now = time.time()
        async with self._lock:
            stale = [
                key
                for key, value in self._data["dedupe"].items()
                if now - value.get("last_seen", 0) > DEDUPE_RETENTION_SEC
            ]
            for key in stale:
                del self._data["dedupe"][key]
            prior = self._data["dedupe"].get(digest)
            if prior is None:
                reports_count = 1
                duplicate = False
                self._data["dedupe"][digest] = {
                    "reports_count": reports_count,
                    "first_seen": now,
                    "last_seen": now,
                }
            else:
                reports_count = int(prior.get("reports_count", 1)) + 1
                duplicate = True
                prior["reports_count"] = reports_count
                prior["last_seen"] = now
            self._save_unlocked()
            return digest, reports_count, duplicate

    async def add_message(
        self,
        tag: str,
        chat_id: int,
        message_id: int,
        *,
        delete_at: float | None = None,
        fingerprint: str | None = None,
        reports_count: int = 1,
    ) -> None:
        record: dict[str, Any] = {
            "chat_id": chat_id,
            "message_id": message_id,
        }
        if delete_at is not None:
            record["delete_at"] = delete_at
        if fingerprint is not None:
            record["fingerprint"] = fingerprint
            record["reports_count"] = reports_count
        async with self._lock:
            self._data["messages"][tag].append(record)
            self._save_unlocked()

    async def find_flagged(
        self, chat_id: int, fingerprint: str
    ) -> dict[str, Any] | None:
        async with self._lock:
            for record in self._data["messages"]["flagged"]:
                if (
                    record.get("chat_id") == chat_id
                    and record.get("fingerprint") == fingerprint
                ):
                    return copy.deepcopy(record)
            return None

    async def remove_message(self, tag: str, message_id: int, chat_id: int) -> None:
        async with self._lock:
            self._data["messages"][tag] = [
                item
                for item in self._data["messages"][tag]
                if not (
                    item["message_id"] == message_id and item["chat_id"] == chat_id
                )
            ]
            self._save_unlocked()

    async def update_flagged_count(
        self, chat_id: int, message_id: int, reports_count: int
    ) -> None:
        async with self._lock:
            for record in self._data["messages"]["flagged"]:
                if (
                    record["chat_id"] == chat_id
                    and record["message_id"] == message_id
                ):
                    record["reports_count"] = reports_count
                    break
            self._save_unlocked()

    async def take_expired_system(self, now: float) -> list[dict[str, Any]]:
        async with self._lock:
            messages = self._data["messages"]["system"]
            expired = [item for item in messages if item.get("delete_at", now + 1) <= now]
            if expired:
                expired_ids = {
                    (item["chat_id"], item["message_id"]) for item in expired
                }
                self._data["messages"]["system"] = [
                    item
                    for item in messages
                    if (item["chat_id"], item["message_id"]) not in expired_ids
                ]
                self._save_unlocked()
            return copy.deepcopy(expired)

    async def clear_tag(self, tag: str) -> list[dict[str, Any]]:
        async with self._lock:
            if tag == "all":
                records = (
                    self._data["messages"]["system"]
                    + self._data["messages"]["flagged"]
                )
                self._data["messages"]["system"] = []
                self._data["messages"]["flagged"] = []
            else:
                records = self._data["messages"][tag]
                self._data["messages"][tag] = []
            self._save_unlocked()
            return copy.deepcopy(records)

    async def queue_deferred(self, task: dict[str, Any]) -> None:
        async with self._lock:
            self._data["deferred"].append(task)
            self._save_unlocked()

    async def claim_due_deferred(self, now: float) -> dict[str, Any] | None:
        async with self._lock:
            for item in self._data["deferred"]:
                if item["next_retry_at"] <= now:
                    item["retry_count"] += 1
                    item["next_retry_at"] = now + 15 * (2 ** (item["retry_count"] - 1))
                    self._save_unlocked()
                    return copy.deepcopy(item)
            return None

    async def remove_deferred(self, task_id: str) -> None:
        async with self._lock:
            self._data["deferred"] = [
                item for item in self._data["deferred"] if item["task_id"] != task_id
            ]
            self._save_unlocked()

    async def budget_status(self) -> tuple[str, int]:
        async with self._lock:
            self._roll_budget_unlocked()
            return (
                self._data["budget"]["utc_date"],
                int(self._data["budget"]["used_today"]),
            )

    async def reserve_budget(self) -> tuple[bool, str, int]:
        async with self._lock:
            self._roll_budget_unlocked()
            budget = self._data["budget"]
            if int(budget["used_today"]) >= GEMINI_DAILY_CAP:
                return False, budget["utc_date"], int(budget["used_today"])
            budget["used_today"] = int(budget["used_today"]) + 1
            self._save_unlocked()
            return True, budget["utc_date"], int(budget["used_today"])

    def _roll_budget_unlocked(self) -> None:
        current_date = _utc_date()
        budget = self._data["budget"]
        if budget.get("utc_date") != current_date:
            budget["utc_date"] = current_date
            budget["used_today"] = 0
            self._save_unlocked()

    async def status_snapshot(self) -> dict[str, int]:
        async with self._lock:
            return {
                "system": len(self._data["messages"]["system"]),
                "flagged": len(self._data["messages"]["flagged"]),
                "deferred": len(self._data["deferred"]),
                "dedupe_keys": len(self._data["dedupe"]),
            }


STATE = StateStore(STATE_PATH)
STATE.load()
BOT = Bot(BOT_TOKEN, default=DefaultBotProperties(parse_mode=ParseMode.HTML))
DP = Dispatcher()
GEMINI = GeminiWorker(
    GEMINI_API_KEY,
    GEMINI_DAILY_CAP,
    STATE.budget_status,
    STATE.reserve_budget,
)
ANALYSIS_QUEUE: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
BACKGROUND_TASKS: list[asyncio.Task[None]] = []
BOT_USERNAME = ""


def _is_admin(message: Message) -> bool:
    return message.from_user is not None and message.from_user.id in ADMIN_IDS


def _escape_for_html(text: str, max_output_chars: int = 3500) -> str:
    low, high = 0, len(text)
    while low < high:
        middle = (low + high + 1) // 2
        if len(html.escape(text[:middle], quote=False)) <= max_output_chars:
            low = middle
        else:
            high = middle - 1
    return html.escape(text[:low], quote=False)


def _addressed_to_bot(message: Message) -> bool:
    if message.chat.type == ChatType.PRIVATE:
        return True
    if message.reply_to_message and message.reply_to_message.from_user:
        if message.reply_to_message.from_user.id == BOT.id:
            return True
    return bool(BOT_USERNAME and f"@{BOT_USERNAME}".casefold() in (message.text or "").casefold())


async def _send_system(chat_id: int, text: str) -> Message:
    message = await BOT.send_message(
        chat_id,
        f"[system] {_escape_for_html(text)}",
        parse_mode=ParseMode.HTML,
    )
    await STATE.add_message(
        "system",
        chat_id,
        message.message_id,
        delete_at=time.time() + SYSTEM_TTL_SEC,
    )
    return message


async def _send_flagged(
    chat_id: int,
    reply_to_message_id: int,
    fingerprint: str,
    reports_count: int,
    explanation: str,
) -> None:
    body = (
        "[flagged] <b>⚠️ Потенциально опасная</b> "
        f"· дублей/репортов: {reports_count}"
    )
    if explanation:
        body += f"\n\n{_escape_for_html(explanation, 3000)}"
    existing = await STATE.find_flagged(chat_id, fingerprint)
    if existing is not None:
        reports_count = max(reports_count, int(existing.get("reports_count", 1)))
        body = (
            "[flagged] <b>⚠️ Потенциально опасная</b> "
            f"· дублей/репортов: {reports_count}"
        )
        if explanation:
            body += f"\n\n{_escape_for_html(explanation, 3000)}"
        try:
            await BOT.edit_message_text(
                body,
                chat_id=chat_id,
                message_id=existing["message_id"],
                parse_mode=ParseMode.HTML,
            )
            await STATE.update_flagged_count(
                chat_id, existing["message_id"], reports_count
            )
            return
        except TelegramAPIError as exc:
            logger.warning("Could not update tracked flagged notice: %s", exc)
            await STATE.remove_message(
                "flagged", existing["message_id"], existing["chat_id"]
            )

    sent = await BOT.send_message(
        chat_id,
        body,
        reply_to_message_id=reply_to_message_id,
        parse_mode=ParseMode.HTML,
    )
    await STATE.add_message(
        "flagged",
        chat_id,
        sent.message_id,
        fingerprint=fingerprint,
        reports_count=reports_count,
    )


async def _deliver_result(task: dict[str, Any], result: WorkerResult) -> None:
    if result.verdict == "review":
        await _send_flagged(
            task["chat_id"],
            task["message_id"],
            task["fingerprint"],
            task["reports_count"],
            result.reply,
        )
    elif task["respond_to"] and result.reply:
        await BOT.send_message(
            task["chat_id"],
            _escape_for_html(result.reply),
            reply_to_message_id=task["message_id"],
            parse_mode=ParseMode.HTML,
        )


async def _process_analysis(task: dict[str, Any]) -> None:
    result = await GEMINI.analyze(task["text"])
    if result.retryable:
        task.update(
            {
                "task_id": hashlib.sha256(
                    f'{task["chat_id"]}:{task["message_id"]}'.encode()
                ).hexdigest(),
                "retry_count": 0,
                "next_retry_at": time.time() + 15,
            }
        )
        await STATE.queue_deferred(task)
        return
    await _deliver_result(task, result)


async def _analysis_queue_worker() -> None:
    while True:
        task = await ANALYSIS_QUEUE.get()
        try:
            await _process_analysis(task)
        except TelegramAPIError as exc:
            logger.warning("Could not deliver queued assistant response: %s", exc)
        finally:
            ANALYSIS_QUEUE.task_done()


async def _process_one_deferred() -> None:
    task = await STATE.claim_due_deferred(time.time())
    if task is None:
        return
    result = await GEMINI.analyze(task["text"])
    if result.retryable:
        if task["retry_count"] >= MAX_DEFERRED_RETRIES:
            await STATE.remove_deferred(task["task_id"])
            await _send_system(
                task["chat_id"],
                "Не удалось повторить AI-запрос; автоматическая проверка остановлена.",
            )
        return
    await STATE.remove_deferred(task["task_id"])
    await _deliver_result(task, result)


async def _maintenance_worker() -> None:
    while True:
        await asyncio.sleep(SYSTEM_SWEEP_INTERVAL_SEC)
        expired = await STATE.take_expired_system(time.time())
        for item in expired:
            try:
                await BOT.delete_message(item["chat_id"], item["message_id"])
            except TelegramAPIError as exc:
                logger.warning("Could not delete expired [system] message: %s", exc)
        try:
            await _process_one_deferred()
        except TelegramAPIError as exc:
            logger.warning("Could not deliver deferred assistant response: %s", exc)


async def _on_startup() -> None:
    global BOT_USERNAME
    bot_info = await BOT.get_me()
    BOT_USERNAME = bot_info.username or ""
    if RENDER_EXTERNAL_URL:
        parsed_url = urlsplit(RENDER_EXTERNAL_URL)
        if parsed_url.scheme != "https" or not parsed_url.netloc:
            raise RuntimeError("RENDER_EXTERNAL_URL must be a valid HTTPS URL")
        await BOT.set_webhook(
            f"{RENDER_EXTERNAL_URL}{BOT_WEBHOOK_PATH}",
            secret_token=BOT_WEBHOOK_SECRET,
            allowed_updates=DP.resolve_used_update_types(),
        )
    BACKGROUND_TASKS.extend(
        [
            asyncio.create_task(_analysis_queue_worker(), name="analysis-queue"),
            asyncio.create_task(_maintenance_worker(), name="maintenance"),
        ]
    )


async def _on_shutdown() -> None:
    for task in BACKGROUND_TASKS:
        task.cancel()
    if BACKGROUND_TASKS:
        await asyncio.gather(*BACKGROUND_TASKS, return_exceptions=True)
    BACKGROUND_TASKS.clear()


DP.startup.register(_on_startup)
DP.shutdown.register(_on_shutdown)


@DP.message(Command("clear"), _is_admin)
async def clear_command(message: Message, command: CommandObject) -> None:
    selection = (command.args or "").strip().lower()
    await _delete_command(message)
    if selection not in {"system", "flagged", "all"}:
        await _send_system(
            message.chat.id, "Использование: /clear <system|flagged|all>"
        )
        return
    records = await STATE.clear_tag(selection)
    deleted = 0
    failed = 0
    for item in records:
        try:
            await BOT.delete_message(item["chat_id"], item["message_id"])
            deleted += 1
        except TelegramAPIError as exc:
            failed += 1
            logger.warning("Could not clear tracked message: %s", exc)
    report = f"Очистка {selection}: удалено {deleted}"
    if failed:
        report += f", не удалось удалить {failed}"
    await _send_system(message.chat.id, report)


@DP.message(Command("budget"), _is_admin)
async def budget_command(message: Message) -> None:
    await _delete_command(message)
    utc_date, used, cap, mode = await GEMINI.status()
    await _send_system(
        message.chat.id,
        f"Бюджет UTC {utc_date}: {used}/{cap}; режим: {mode}",
    )


@DP.message(Command("status"), _is_admin)
async def status_command(message: Message) -> None:
    await _delete_command(message)
    state_status = await STATE.status_snapshot()
    utc_date, used, cap, mode = await GEMINI.status()
    await _send_system(
        message.chat.id,
        (
            f"Очередь: {ANALYSIS_QUEUE.qsize()}; deferred: {state_status['deferred']}; "
            f"кэш: {GEMINI.cache_size}; трекер: system={state_status['system']}, "
            f"flagged={state_status['flagged']}, dedupe={state_status['dedupe_keys']}; "
            f"бюджет UTC {utc_date}: {used}/{cap} ({mode})"
        ),
    )


async def _delete_command(message: Message) -> None:
    try:
        await message.delete()
    except TelegramAPIError as exc:
        logger.warning("Could not delete admin command: %s", exc)


@DP.message(F.text)
async def text_message_handler(message: Message) -> None:
    if message.from_user is None or message.from_user.is_bot:
        return
    text = message.text or ""
    if text.startswith("/"):
        return

    fingerprint, reports_count, duplicate = await STATE.record_text(text)
    if duplicate:
        await _send_flagged(
            message.chat.id,
            message.message_id,
            fingerprint,
            reports_count,
            "Обнаружен повторяющийся текст.",
        )
        return

    if message.chat.type not in {ChatType.GROUP, ChatType.SUPERGROUP, ChatType.PRIVATE}:
        return
    if not _addressed_to_bot(message):
        return

    await ANALYSIS_QUEUE.put(
        {
            "chat_id": message.chat.id,
            "message_id": message.message_id,
            "text": text,
            "fingerprint": fingerprint,
            "reports_count": reports_count,
            "respond_to": True,
        }
    )


async def _health(_: web.Request) -> web.Response:
    return web.Response(text="ok", content_type="text/plain")


async def _close_webhook_session(_: web.Application) -> None:
    await BOT.session.close()


def _run_webhook() -> None:
    app = web.Application()
    app.router.add_get("/health", _health)
    app.on_cleanup.append(_close_webhook_session)
    SimpleRequestHandler(
        dispatcher=DP,
        bot=BOT,
        secret_token=BOT_WEBHOOK_SECRET,
    ).register(app, path=BOT_WEBHOOK_PATH)
    setup_application(app, DP, bot=BOT)
    web.run_app(app, host="0.0.0.0", port=PORT)


async def _run_polling() -> None:
    try:
        await DP.start_polling(BOT, allowed_updates=DP.resolve_used_update_types())
    finally:
        await BOT.session.close()


if __name__ == "__main__":
    if RENDER_EXTERNAL_URL:
        _run_webhook()
    else:
        asyncio.run(_run_polling())
