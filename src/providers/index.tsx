import React, { type ReactNode } from 'react';
import {
  VideoProvider,
  TimeStatsProvider,
  AIProvider,
  ApiKeyProvider,
  ErrorProvider
} from '../contexts/AppContext';
import { SubtitleProvider } from '../contexts/SubtitleContext';
import { ListeningProvider } from '../contexts/ListeningContext';

interface ProviderProps {
  children: ReactNode;
}

export const VideoProviders: React.FC<ProviderProps> = ({ children }) => (
  <VideoProvider>
    <SubtitleProvider>
      <ListeningProvider>
        <TimeStatsProvider>{children}</TimeStatsProvider>
      </ListeningProvider>
    </SubtitleProvider>
  </VideoProvider>
);

export const AIProviders: React.FC<ProviderProps> = ({ children }) => (
  <AIProvider>{children}</AIProvider>
);

export const AppProviders: React.FC<ProviderProps> = ({ children }) => (
  <ErrorProvider>
    <ApiKeyProvider>{children}</ApiKeyProvider>
  </ErrorProvider>
);
