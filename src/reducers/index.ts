import type {
  VideoState,
  VideoAction,
  AiState,
  AiAction,
  ApiKeyState,
  ApiKeyAction
} from '../types/state';

// 视频相关的 reducer
export const videoReducer = (state: VideoState, action: VideoAction): VideoState => {
  switch (action.type) {
    case 'SET_VIDEO_PATH':
      return state.videoPath === action.payload ? state : {
        ...state, videoPath: action.payload, duration: 0, isPlaying: false, subtitleText: '', isLoaded: false
      };
    case 'SET_DURATION':
      return { ...state, duration: action.payload };
    case 'SET_IS_PLAYING':
      return { ...state, isPlaying: action.payload };
    case 'SET_SUBTITLE_TEXT':
      return { ...state, subtitleText: action.payload };
    case 'SET_VIDEO_LOADED':
      return { ...state, isLoaded: action.payload };
    default:
      return state;
  }
};

// AI 学习助手的 reducer
export const aiReducer = (state: AiState, action: AiAction): AiState => {
  switch (action.type) {
    case 'SET_SELECTED_TEXT':
      return { ...state, selectedText: action.payload };
    case 'SET_EXPLANATION':
      return { ...state, explanation: action.payload };
    case 'SET_LOADING':
      return { ...state, loading: action.payload };
    default:
      return state;
  }
};

// API Key 设置的 reducer
export const apiKeyReducer = (state: ApiKeyState, action: ApiKeyAction): ApiKeyState => {
  switch (action.type) {
    case 'SET_API_KEY':
      return { ...state, apiKey: action.payload };
    case 'SET_MODEL_URL':
      return { ...state, modelUrl: action.payload };
    case 'SET_SHOW_INPUT':
      return { ...state, showInput: action.payload };
    case 'SET_STATUS':
      return { ...state, status: action.payload };
    case 'SET_CONFIG_SOURCE':
      return { ...state, configSource: action.payload };
    default:
      return state;
  }
};
