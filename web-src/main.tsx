import { render } from 'preact';
import './styles/tokens.css';
import './styles/hud.css';
import { App } from './App.js';

render(<App />, document.getElementById('app')!);
