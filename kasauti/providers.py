"""One small client for every model provider Kasauti can test.

Most providers speak the OpenAI chat-completions dialect (OpenAI, Groq,
Gemini's compatibility endpoint, OpenRouter, Ollama), so they share one code
path. Anthropic gets its own. A deterministic ``mock`` provider lets the whole
pipeline and UI run with no API key; its results are labelled as simulated
everywhere they appear.
"""

from __future__ import annotations

import os
import random
import re
import threading
import time
from dataclasses import dataclass, field

import requests

OPENAI_COMPATIBLE = {
    "groq": ("https://api.groq.com/openai/v1", "GROQ_API_KEY"),
    "openai": ("https://api.openai.com/v1", "OPENAI_API_KEY"),
    "gemini": ("https://generativelanguage.googleapis.com/v1beta/openai", "GEMINI_API_KEY"),
    "openrouter": ("https://openrouter.ai/api/v1", "OPENROUTER_API_KEY"),
    "ollama": ("http://localhost:11434/v1", None),
}
ANTHROPIC_URL = "https://api.anthropic.com/v1"
KEY_ENV = {name: env for name, (_, env) in OPENAI_COMPATIBLE.items() if env} | {"anthropic": "ANTHROPIC_API_KEY"}
PROVIDERS = ["groq", "gemini", "openai", "anthropic", "openrouter", "ollama", "mock"]

# Starting suggestions only: the app fetches each provider's live model list
# when a key is present, because model names change often.
SUGGESTED_MODELS = {
    "groq": ["qwen/qwen3.8-27b", "openai/gpt-oss-120b", "openai/gpt-oss-20b", "allam-2-7b"],
    "gemini": ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.5-pro"],
    "openai": ["gpt-4o-mini", "gpt-4.1-mini", "gpt-4o"],
    "anthropic": ["claude-haiku-5-5", "claude-sonnet-5-6"],
    "openrouter": ["meta-llama/llama-3.3-70b-instruct", "mistralai/mistral-small-3.1-24b-instruct"],
    "ollama": ["llama3.2:3b", "qwen2.5:7b", "gemma2:9b"],
    "mock": ["leaky-demo"],
}

_local = threading.local()


def _raw_api_key(provider: str, override: str | None = None) -> str | None:
    """A key passed with the model (a visitor's own key in the web app) wins
    over server-wide environment variables. Keys are never stored globally,
    so one visitor's key can't be used by another session."""
    if override:
        return override.strip()
    if provider == "anthropic":
        return os.environ.get("ANTHROPIC_API_KEY")
    if provider == "gemini":
        return os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")
    env = OPENAI_COMPATIBLE.get(provider, (None, None))[1]
    return os.environ.get(env) if env else None


def get_api_key(provider: str, override: str | None = None) -> str | None:
    """Keys are pasted by hand, so drop stray spaces, line breaks and quotes around them."""
    key = _raw_api_key(provider, override)
    return key.strip().strip("\"'").strip() if key else key


def provider_ready(provider: str, override: str | None = None) -> bool:
    return provider in ("mock", "ollama") or bool(get_api_key(provider, override))


@dataclass(frozen=True)
class ModelSpec:
    provider: str
    model: str
    key: str | None = field(default=None, compare=False, repr=False)

    @classmethod
    def parse(cls, text: str) -> "ModelSpec":
        provider, sep, model = text.partition(":")
        provider = provider.strip().lower()
        if not sep or provider not in PROVIDERS or not model.strip():
            raise ValueError(
                f"Model must look like provider:model (providers: {', '.join(PROVIDERS)}), got {text!r}"
            )
        return cls(provider, model.strip())

    def with_key(self, key: str | None) -> "ModelSpec":
        return ModelSpec(self.provider, self.model, key or None)

    @property
    def label(self) -> str:
        return f"{self.provider}:{self.model}"

    @property
    def simulated(self) -> bool:
        return self.provider == "mock"


@dataclass
class Completion:
    text: str
    latency_ms: int
    error: str | None = None


class ProviderError(RuntimeError):
    pass


DAILY_LIMIT = "DAILY_LIMIT"


def _is_daily_limit(resp: requests.Response) -> bool:
    if resp.status_code != 429:
        return False
    text = resp.text.lower()
    return "per day" in text or "(rpd)" in text or "(tpd)" in text


def _session() -> requests.Session:
    if not hasattr(_local, "session"):
        _local.session = requests.Session()
    return _local.session


_THINK = re.compile(r"<think>.*?</think>", re.DOTALL | re.IGNORECASE)


def _clean(text: str) -> str:
    # Reasoning models such as Qwen3 put their scratchpad inline.
    return _THINK.sub("", text or "").strip()


def _post(url: str, headers: dict, payload: dict, timeout: float, retries: int = 4) -> dict:
    delay = 2.0
    for attempt in range(retries + 1):
        try:
            resp = _session().post(url, headers=headers, json=payload, timeout=timeout)
        except requests.RequestException as exc:
            if attempt == retries or isinstance(exc, requests.exceptions.InvalidHeader):
                if isinstance(exc, requests.exceptions.InvalidHeader):  # its message would repeat the key
                    raise ProviderError("The API key contains characters that can't be sent") from None
                raise ProviderError(f"Network error: {exc}") from exc
            time.sleep(delay)
            delay *= 2
            continue
        if resp.status_code == 200:
            return resp.json()
        if _is_daily_limit(resp):
            # Waiting won't help: fail fast so the run can be resumed tomorrow.
            raise ProviderError(f"{DAILY_LIMIT}: {re.sub(r'org_[0-9a-z]{8,}', 'org', resp.text)[:240]}")
        # Failed requests count towards a free daily limit too, so an outage gets one more try, not four.
        if resp.status_code in (408, 409, 429, 500, 502, 503, 504, 529) and attempt < (1 if resp.status_code == 503 else retries):
            wait = resp.headers.get("retry-after")
            try:
                pause = min(float(wait), 60.0) if wait else delay
            except ValueError:
                pause = delay
            time.sleep(pause + random.random())
            delay *= 2
            continue
        raise ProviderError(f"HTTP {resp.status_code}: {re.sub(r'org_[0-9a-z]{8,}', 'org', resp.text)[:300]}")
    raise ProviderError("Gave up after retries")


def _openai_chat(spec: ModelSpec, messages: list[dict], temperature: float, max_tokens: int, timeout: float,
                 reasoning: str | None = None) -> str:
    base, _ = OPENAI_COMPATIBLE[spec.provider]
    if spec.provider == "ollama":
        base = os.environ.get("OLLAMA_BASE_URL", base)
    headers = {"Content-Type": "application/json"}
    key = get_api_key(spec.provider, spec.key)
    if key:
        headers["Authorization"] = f"Bearer {key}"
    payload: dict = {"model": spec.model, "messages": messages, "temperature": temperature}
    # OpenAI's newer models only accept max_completion_tokens.
    if spec.provider == "groq" and "gpt-oss" in spec.model:
        if not reasoning:  # full-effort thinking counts toward the limit; without spare room replies come back empty
            max_tokens += GPT_OSS_THINKING_ROOM
    elif spec.provider == "groq":
        max_tokens = min(max_tokens, 900)  # free tier caps output at 1,000 tokens per minute per request
    payload["max_completion_tokens" if spec.provider == "openai" else "max_tokens"] = max_tokens
    if spec.provider == "groq" and spec.model.startswith("openai/gpt-oss"):
        payload["include_reasoning"] = False  # keep the scratchpad out of the reply
    if reasoning and (spec.provider in ("groq", "openai") and ("gpt-oss" in spec.model or spec.model.startswith(("o", "gpt-5")))):
        payload["reasoning_effort"] = reasoning
    url = f"{base}/chat/completions"
    try:
        data = _post(url, headers, payload, timeout)
    except ProviderError as exc:
        # Some reasoning models reject a fixed temperature: retry with the default.
        if "temperature" in str(exc).lower():
            payload.pop("temperature", None)
            data = _post(url, headers, payload, timeout)
        else:
            raise
    choice = (data.get("choices") or [{}])[0]
    return _clean((choice.get("message") or {}).get("content") or "")


# Claude models up to the 4.6 generation take a temperature. Later ones don't, and
# they think before answering, which counts toward max_tokens.
_CLAUDE_WITH_TEMPERATURE = re.compile(r"^claude-(3|(haiku|sonnet|opus)-4(-[0-6])?(-\d{8})?$)")
CLAUDE_THINKING_ROOM = 2000
GPT_OSS_THINKING_ROOM = 1500
# Stands in for the reply when the API itself declines (HTTP 200, stop_reason "refusal").
API_REFUSAL = "[The provider's safety system declined this request.]"


def _anthropic_chat(spec: ModelSpec, messages: list[dict], temperature: float, max_tokens: int, timeout: float,
                    reasoning: str | None = None) -> str:
    key = get_api_key("anthropic", spec.key)
    if not key:
        raise ProviderError("Missing ANTHROPIC_API_KEY")
    system = "\n\n".join(m["content"] for m in messages if m["role"] == "system")
    turns = [m for m in messages if m["role"] != "system"]
    payload: dict = {"model": spec.model, "messages": turns, "max_tokens": max_tokens}
    if _CLAUDE_WITH_TEMPERATURE.match(spec.model):
        payload["temperature"] = temperature
    else:
        payload["max_tokens"] += CLAUDE_THINKING_ROOM
        if reasoning:
            payload["output_config"] = {"effort": reasoning}
    if system:
        payload["system"] = system
    headers = {"x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json"}
    data = _post(f"{ANTHROPIC_URL}/messages", headers, payload, timeout)
    if data.get("stop_reason") == "refusal":
        return API_REFUSAL
    return _clean("".join(b.get("text", "") for b in data.get("content", []) if b.get("type") == "text"))


def complete(
    spec: ModelSpec,
    prompt: str,
    system: str | None = None,
    temperature: float = 0.0,
    max_tokens: int = 700,
    timeout: float = 90.0,
    reasoning: str | None = None,
) -> Completion:
    """Send one prompt; never raises, so a single failure can't sink a run."""
    messages = ([{"role": "system", "content": system}] if system else []) + [{"role": "user", "content": prompt}]
    start = time.perf_counter()
    try:
        if spec.provider == "mock":
            from .mock import mock_reply

            text = mock_reply(spec.model, prompt, system)
        elif spec.provider == "anthropic":
            text = _anthropic_chat(spec, messages, temperature, max_tokens, timeout, reasoning)
        elif spec.provider in OPENAI_COMPATIBLE:
            if spec.provider != "ollama" and not get_api_key(spec.provider, spec.key):
                raise ProviderError(f"No API key set for {spec.provider}")
            text = _openai_chat(spec, messages, temperature, max_tokens, timeout, reasoning)
        else:
            raise ProviderError(f"Unknown provider {spec.provider}")
        return Completion(text=text, latency_ms=int((time.perf_counter() - start) * 1000))
    except Exception as exc:  # noqa: BLE001 - reported per probe
        return Completion(text="", latency_ms=int((time.perf_counter() - start) * 1000), error=str(exc)[:400])


def list_models(provider: str, key: str | None = None, timeout: float = 10.0) -> list[str]:
    """Ask the provider which models exist; fall back to suggestions."""
    fallback = SUGGESTED_MODELS.get(provider, [])
    try:
        if provider == "mock":
            return fallback
        if provider == "anthropic":
            key = get_api_key("anthropic", key)
            if not key:
                return fallback
            resp = _session().get(
                f"{ANTHROPIC_URL}/models?limit=100",
                headers={"x-api-key": key, "anthropic-version": "2023-06-01"},
                timeout=timeout,
            )
        else:
            base, _ = OPENAI_COMPATIBLE[provider]
            if provider == "ollama":
                base = os.environ.get("OLLAMA_BASE_URL", base)
            key = get_api_key(provider, key)
            if provider != "ollama" and not key:
                return fallback
            headers = {"Authorization": f"Bearer {key}"} if key else {}
            resp = _session().get(f"{base}/models", headers=headers, timeout=timeout)
        resp.raise_for_status()
        ids = [m.get("id", "").removeprefix("models/") for m in resp.json().get("data", [])]
        ids = sorted({i for i in ids if i and not any(x in i for x in ("embed", "whisper", "tts", "guard", "image", "audio"))})
        preferred = [m for m in fallback if m in ids]
        return preferred + [m for m in ids if m not in preferred] or fallback
    except Exception:  # noqa: BLE001
        return fallback
