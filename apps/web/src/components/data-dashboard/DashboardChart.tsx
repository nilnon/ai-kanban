import { useEffect, useRef, useState } from 'react';
import * as echarts from 'echarts/core';
import { BarChart, BoxplotChart, CandlestickChart, FunnelChart, GaugeChart, HeatmapChart, LineChart, PieChart, RadarChart, ScatterChart, TreemapChart } from 'echarts/charts';
import { AriaComponent, GridComponent, LegendComponent, RadarComponent, TooltipComponent, VisualMapComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import type { ECElementEvent } from 'echarts/core';
import type { BiField, BiQueryResult, BiWidget } from '../../services/biService';
import { buildChartOption } from './chartOptions';

echarts.use([BarChart, BoxplotChart, CandlestickChart, FunnelChart, GaugeChart, HeatmapChart, LineChart, PieChart, RadarChart, ScatterChart, TreemapChart, AriaComponent, GridComponent, LegendComponent, RadarComponent, TooltipComponent, VisualMapComponent, SVGRenderer]);

export default function DashboardChart({ widget, result, fields, onDrillDown }: {
  widget: BiWidget;
  result?: BiQueryResult;
  fields: BiField[];
  onDrillDown?: (field: string, value: string) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const chart = echarts.init(element, null, { renderer: 'svg' });
    const render = () => {
      const css = getComputedStyle(element);
      const color = (name: string) => css.getPropertyValue(name).trim();
      // Resolve color-mix/var tokens through computed color before passing to ECharts.
      const resolve = (name: string) => { element.style.color = `var(${name})`; return getComputedStyle(element).color; };
      const built = buildChartOption(widget, result?.data || [], fields, {
        text: resolve('--dashboard-text'), muted: resolve('--dashboard-faint'), line: resolve('--dashboard-line'), surface: resolve('--dashboard-surface'),
        colors: ['--dashboard-accent', '--dashboard-down', '--dashboard-up', '--dashboard-muted'].map(resolve), up: color('--dashboard-up'), down: color('--dashboard-down'),
      });
      if (built.option && result) { chart.setOption(built.option, { notMerge: true }); setMessage(null); }
      else { chart.clear(); setMessage(result ? built.message || '无匹配数据' : '加载中'); }
    };
    render();
    const drillDownField = widget.dimensions?.[0];
    const handleClick = (params: ECElementEvent) => {
      if (!onDrillDown || !drillDownField || params.componentType !== 'series') return;
      const value = typeof params.name === 'string' ? params.name : String(params.name ?? '');
      if (value) onDrillDown(drillDownField, value);
    };
    chart.on('click', handleClick);
    const resize = new ResizeObserver(() => chart.resize()); resize.observe(element);
    const theme = new MutationObserver(render); theme.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
    return () => { chart.off('click', handleClick); resize.disconnect(); theme.disconnect(); chart.dispose(); };
  }, [widget, result, fields, onDrillDown]);
  const drillable = Boolean(onDrillDown && widget.dimensions?.[0]);
  return <div className="data-dashboard-echart-wrap"><div ref={root} className={`data-dashboard-chart${drillable ? ' is-drillable' : ''}`} data-chart-type={widget.chart_type || 'line'} data-drillable={drillable ? 'true' : 'false'} role="img" aria-label={`${widget.title}数据图${drillable ? '，点击图形下钻' : ''}`} />{message && <div className="data-dashboard-chart-message" role="status">{message}</div>}</div>;
}
