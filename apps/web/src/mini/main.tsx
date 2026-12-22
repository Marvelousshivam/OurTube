import React from 'react';
import ReactDOM from 'react-dom/client';
import '../theme/fonts.css';
import { MiniPlayerWindow } from './MiniPlayerWindow';

ReactDOM.createRoot(document.getElementById('mini-root')!).render(
  <React.StrictMode>
    <MiniPlayerWindow />
  </React.StrictMode>
);
