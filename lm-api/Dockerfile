FROM ghcr.io/ggml-org/llama.cpp:server

EXPOSE 7860

HEALTHCHECK --interval=30s --timeout=10s --start-period=30m --retries=3 CMD ["curl", "-f", "http://localhost:7860/health"]

CMD ["--hf-repo", "Qwen/Qwen2.5-3B-Instruct-GGUF", "--hf-file", "qwen2.5-3b-instruct-q4_k_m.gguf", "--port", "7860", "--host", "0.0.0.0"]
