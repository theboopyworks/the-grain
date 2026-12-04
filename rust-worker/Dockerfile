# Multi-stage build: compile the worker with cargo, ship a slim runtime image.
FROM rust:1-slim-bookworm AS build
WORKDIR /build
# Cache dependencies: copy manifests, build a stub, then the real sources.
COPY Cargo.toml ./
RUN mkdir src && echo 'fn main(){}' > src/main.rs && cargo build --release || true
COPY src ./src
# Touch main so cargo rebuilds it against the real sources.
RUN touch src/main.rs && cargo build --release

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=build /build/target/release/crawl-worker /usr/local/bin/crawl-worker
# Non-root.
RUN useradd -r -u 10001 worker
USER worker
ENTRYPOINT ["crawl-worker"]
