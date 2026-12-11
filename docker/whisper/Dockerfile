# Speech to text for voice notes and meeting recordings (lib/transcribe.ts):
# whisper.cpp's server, compiled here when the app is deployed, with the model
# inside the image. Flowplan reaches it at http://whisper:8080 (WHISPER_URL in
# docker-compose.yml); it has no domain and is never published.
#
# Compiled for the CPU of the machine that builds it (ggml's default), so the
# image must run on the server that built it – which is what Coolify does.
#
# WHISPER_CPP_MODEL picks the model (multilingual; RAM while transcribing):
#   base ≈ 0.5 GB · small ≈ 1 GB · medium ≈ 2.5 GB · large-v3-turbo ≈ 2 GB
# A "-q5_1" suffix (e.g. small-q5_1) is a smaller, slightly less exact variant.
FROM debian:bookworm-slim AS build
ARG WHISPER_CPP_VERSION=v1.9.6
ARG WHISPER_CPP_MODEL=small
RUN apt-get update \
  && apt-get install -y --no-install-recommends build-essential ca-certificates cmake curl git \
  && rm -rf /var/lib/apt/lists/*
RUN git clone --depth 1 --branch "${WHISPER_CPP_VERSION}" https://github.com/ggml-org/whisper.cpp /src
WORKDIR /src
# Static, so the one binary is all the next stage needs. Two jobs keep the
# build small enough for a server that is serving at the same time.
RUN cmake -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DWHISPER_BUILD_TESTS=OFF \
  && cmake --build build --target whisper-server -j 2
RUN curl -fL --retry 3 -o /model.bin "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${WHISPER_CPP_MODEL}.bin"

FROM debian:bookworm-slim
# ffmpeg turns what browsers record (WebM/Opus, MP4) into the WAV whisper
# reads (--convert); libgomp is the OpenMP runtime the binary was built with.
RUN apt-get update \
  && apt-get install -y --no-install-recommends curl ffmpeg libgomp1 \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --system --create-home whisper
COPY --from=build /src/build/bin/whisper-server /usr/local/bin/whisper-server
COPY --from=build /model.bin /models/model.bin
USER whisper
WORKDIR /home/whisper
ENV WHISPER_THREADS=4
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8080/health || exit 1
# The OpenAI path Flowplan calls; "auto" detects the language when a request
# names none.
CMD ["sh", "-c", "exec whisper-server --host 0.0.0.0 --port 8080 --model /models/model.bin --inference-path /v1/audio/transcriptions --convert --tmp-dir /tmp --language auto --threads \"$WHISPER_THREADS\""]
