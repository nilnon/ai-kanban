from pathlib import Path
import os

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from api.bi.routes import router

app = FastAPI(title='AI Kanban', version='0.1.0')
app.add_middleware(CORSMiddleware, allow_origins=os.environ.get('AI_KANBAN_CORS_ORIGINS', 'http://localhost:5178,http://127.0.0.1:5178').split(','), allow_methods=['*'], allow_headers=['*'])
app.include_router(router, prefix='/api')


@app.get('/api/health')
def health():
    return {'ok': True, 'data': {'service': 'ai-kanban', 'version': '0.1.0'}}


dist = Path(__file__).resolve().parent.parent / 'frontend' / 'dist'
if (dist / 'assets').is_dir():
    app.mount('/assets', StaticFiles(directory=dist / 'assets'), name='assets')


@app.get('/')
@app.get('/data-dashboard')
def frontend():
    index = dist / 'index.html'
    if not index.is_file():
        raise HTTPException(503, '前端尚未构建')
    return FileResponse(index)
