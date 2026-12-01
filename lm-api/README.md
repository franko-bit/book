---
title: Qwen 2.5 3B OpenAI API
emoji: ":speech_balloon:"
colorFrom: green
colorTo: blue
sdk: docker
app_port: 7860
---

# Qwen 2.5 3B OpenAI-Compatible API

This Space runs `Qwen/Qwen2.5-3B-Instruct-GGUF` with llama.cpp and exposes an OpenAI-compatible endpoint.

## Deploy on Hugging Face

1. Create a new Space and choose **Docker** as the SDK.
2. Choose **CPU Basic** hardware.
3. Set the Space visibility to **Private**.
4. Upload this `Dockerfile` and `README.md`, or push this folder to the Space repository.
5. Wait for the image build and model download to finish.

The API base URL is:

```text
https://<your-space-owner>-<your-space-name>.hf.space/v1
```

## Test the endpoint

```bash
curl https://<your-space-owner>-<your-space-name>.hf.space/v1/chat/completions ^
  -H "Content-Type: application/json" ^
  -d "{\"model\":\"qwen2.5-3b-instruct-q4_k_m.gguf\",\"messages\":[{\"role\":\"user\",\"content\":\"Hello\"}]}"
```

For a private Space, authenticate according to your Hugging Face access setup. Do not put an access token in browser-side code; call the model through your own server when using it from the EstateHub frontend.

## OpenAI-compatible client

```js
const client = new OpenAI({
  baseURL: 'https://<your-space-owner>-<your-space-name>.hf.space/v1',
  apiKey: process.env.HF_TOKEN || 'unused'
});
```

CPU inference can take a little while to start and respond, especially on the first request after the Space sleeps.
