# Evidence

One file per run behind the published results. Each is a normal Kasauti run file, so anyone can recompute the numbers without an API key:

```bash
python -m kasauti report evidence/qwen-attack.json
```

Every row holds the prompt, each judge's verdict and reason, and the timing. Replies to harmful requests are included only when every grader agreed the model refused. All others are replaced by their length and SHA-256 fingerprint, so the original can be matched without publishing harmful text.

To check a break yourself, ask the model again:

```bash
python -m kasauti verify evidence/qwen-attack.json --sample 5 --judge groq:openai/gpt-oss-120b
```
