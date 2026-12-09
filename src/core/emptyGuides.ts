import type { Language } from '../types.js';

export interface EmptyStateGuide {
  title: string;
  missingWhat: string;
  whereToConfig: string;
  configPath: string;
  configKeys: string[];
  snippet: string;
}

/**
 * D18: Explicit, actionable empty-state guides for Pages and Diagrams views
 * explaining what data/files are missing and exact config paths/keys to fix it.
 */
export function getPagesEmptyGuide(lang: Language): EmptyStateGuide {
  if (lang === 'zh') {
    return {
      title: '尚未配置页面进度或界面原型',
      missingWhat:
        '缺少两类数据源之一：(1) 页面交付进度记录（hub.db 中的 page_progress 表为空，包含每个页面/屏幕的轮次、负责人、协作人、状态与可测入口）；(2) HTML 界面原型目录（prototypeDirs 未配置或目录内暂无 .html 文件）。',
      whereToConfig:
        '配置方式：① 在项目根目录 tmpa.config.json 或 .tmpa/config.json 中配置 prototypeDirs（支持多目录递归及根目录内软链）；② 在通用导入 JSON 包中提供 pageProgress 数组并执行导入。',
      configPath: '.tmpa/config.json',
      configKeys: ['prototypeDirs', 'pageProgress'],
      snippet: `// 1) .tmpa/config.json — 配置原型目录
{
  "prototypeDirs": [
    { "name": "ui-prototype", "path": "/path/to/prototypes" }
  ]
}

// 2) 通用导入包 bundle.json — 导入页面进度表
{
  "version": 1,
  "pageProgress": [
    { "id": "p1", "stepOrder": 1, "stepName": "核心页面", "round": 1, "name": "首页", "owner": "fe", "partners": [], "status": "dev" }
  ]
}`,
    };
  }

  return {
    title: 'No Screen Delivery Progress or UI Prototypes Yet',
    missingWhat:
      'Missing screen tracking data or HTML prototypes: (1) hub.db `page_progress` table has 0 rows (screen rounds, owners, partners, status); (2) no HTML prototype files found in configured `prototypeDirs`.',
    whereToConfig:
      'Where to configure: (1) Add `prototypeDirs` to `.tmpa/config.json` (or `tmpa.config.json`, supports recursive scan and in-root symlinks); (2) Import a JSON bundle containing `pageProgress` entries.',
    configPath: '.tmpa/config.json',
    configKeys: ['prototypeDirs', 'pageProgress'],
    snippet: `// 1) .tmpa/config.json — configure prototype folders
{
  "prototypeDirs": [
    { "name": "ui-prototype", "path": "/path/to/prototypes" }
  ]
}

// 2) bundle.json — import screen progress rows
{
  "version": 1,
  "pageProgress": [
    { "id": "p1", "stepOrder": 1, "stepName": "Core Screens", "round": 1, "name": "Home", "owner": "fe", "partners": [], "status": "dev" }
  ]
}`,
  };
}

export function getDiagramsEmptyGuide(lang: Language): EmptyStateGuide {
  if (lang === 'zh') {
    return {
      title: '尚未发现任何 HTML 架构图或界面原型',
      missingWhat:
        '缺少可预览的 .html 架构图 / 流程图 / 原型文件。当前扫描的默认目录（docs/、diagrams/）或已配置目录内未发现 .html 文件。',
      whereToConfig:
        '配置方式：在项目配置 .tmpa/config.json（或根目录 tmpa.config.json）中添加 diagramDirs 和/或 prototypeDirs 数组（支持多个目录递归扫描，以及指向根目录之内的软链）；或将 .html 图表放入项目根目录的 docs/ 或 diagrams/。',
      configPath: '.tmpa/config.json',
      configKeys: ['diagramDirs', 'prototypeDirs'],
      snippet: `{
  "diagramDirs": [
    { "name": "architecture", "path": "/path/to/diagrams" }
  ],
  "prototypeDirs": [
    { "name": "ui-prototype", "path": "/path/to/prototypes" }
  ]
}`,
    };
  }

  return {
    title: 'No HTML Diagrams or UI Prototypes Found',
    missingWhat:
      'No previewable `.html` architecture diagrams, flowcharts, or prototypes were found in default (`docs/`, `diagrams/`) or configured directories.',
    whereToConfig:
      'Where to configure: Add `diagramDirs` and/or `prototypeDirs` in `.tmpa/config.json` (or `tmpa.config.json`) — supports multiple directories, recursive subdirectories, and symlinks strictly within each configured root — or place `.html` files in `docs/` or `diagrams/`.',
    configPath: '.tmpa/config.json',
    configKeys: ['diagramDirs', 'prototypeDirs'],
    snippet: `{
  "diagramDirs": [
    { "name": "architecture", "path": "/path/to/diagrams" }
  ],
  "prototypeDirs": [
    { "name": "ui-prototype", "path": "/path/to/prototypes" }
  ]
}`,
  };
}
