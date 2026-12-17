import React from 'react';
import { createRoot } from 'react-dom/client';
import './styles/theme.css';
import './styles/base.css';
import './styles/pages.css';
import './styles/workspace.css';
import './styles/refresh.css';
import './motion';
import App from './App.jsx';

if (/Mac/i.test(navigator.platform)) document.documentElement.classList.add('mac');

createRoot(document.getElementById('root')).render(<App />);
