from __future__ import annotations

import uvicorn

from app import app, pick_port


def main() -> None:
    port = pick_port(8500)
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="info")


if __name__ == "__main__":
    main()

