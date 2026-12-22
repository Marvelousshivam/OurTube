import React from 'react';
import './components/common/MaterialComponents';
import { TitleBar } from './components/layout/TitleBar';
import { AppLayout } from './components/layout/AppLayout';

export const App: React.FC = () => {
  return (
    <>
      <TitleBar />
      <AppLayout />
    </>
  );
};

export default App;
