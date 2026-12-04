FROM ghcr.io/astral-sh/uv:0.13.12 AS uv
FROM python:3.12-slim
COPY --from=uv /uv /usr/local/bin/uv
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-cache
COPY agent.py backend.py ./
RUN useradd --create-home agent && chown -R agent:agent /app
USER agent
RUN uv run --frozen -m livekit.agents download-files
CMD ["uv", "run", "--frozen", "agent.py", "start", "--log-level", "warn"]
