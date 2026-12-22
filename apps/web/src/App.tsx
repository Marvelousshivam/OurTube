import React from 'react';
import './components/common/MaterialComponents';
import { TitleBar } from './components/layout/TitleBar';
import { AppLayout } from './components/layout/AppLayout';
import { CrashScreen } from './components/layout/CrashScreen';

export const App: React.FC = () => {
  return (
    <>
      <TitleBar />
      <CrashScreen>
        <AppLayout />
      </CrashScreen>
    </>
  );
};

export default App;
