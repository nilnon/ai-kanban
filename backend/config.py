from pathlib import Path
import os

PROJECT_DIR = Path(__file__).resolve().parent.parent
configured = Path(os.environ.get('AI_KANBAN_DATA_DIR', 'data')).expanduser()
DATA_DIR = configured.resolve() if configured.is_absolute() else (PROJECT_DIR / configured).resolve()
