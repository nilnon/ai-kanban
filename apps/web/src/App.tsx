import { Moon, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';
import DataDashboard from './pages/DataDashboard';

export default function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => localStorage.getItem('ai-kanban-theme') === 'dark' ? 'dark' : 'light');
  useEffect(() => { document.documentElement.classList.toggle('light', theme === 'light'); document.documentElement.classList.toggle('dark', theme === 'dark'); localStorage.setItem('ai-kanban-theme', theme); }, [theme]);
  return <DataDashboard themeToggle={<button type="button" className="data-dashboard-icon-button" data-testid="theme-toggle" aria-label={theme === 'light' ? '切换为深色主题' : '切换为浅色主题'} onClick={() => setTheme((current) => current === 'light' ? 'dark' : 'light')}>{theme === 'light' ? <Moon size={16} /> : <Sun size={16} />}</button>} />;
}
