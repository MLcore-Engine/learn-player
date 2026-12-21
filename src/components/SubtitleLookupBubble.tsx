import React, { useEffect, useRef, useState } from 'react';
import ContextualBubble, { type ContextualBubbleProps } from './ContextualBubble';
import dictionaryService, { formatDictionaryResult } from '../utils/dictionaryService';
import { ipcClient } from '../services/ipcClient';

/** Reuse the user's local dictionary for video and transcript selections. */
const SubtitleLookupBubble: React.FC<ContextualBubbleProps> = (props) => {
  const [feedback, setFeedback] = useState('');
  const [loading, setLoading] = useState(false);
  const [needsDictionary, setNeedsDictionary] = useState(false);
  const generation = useRef(0);
  useEffect(() => () => { generation.current++; }, []);

  const lookup = async (): Promise<void> => {
    const request = ++generation.current;
    setLoading(true);
    setFeedback('');
    setNeedsDictionary(false);
    try {
      const result = await dictionaryService.lookup(props.text);
      if (request !== generation.current) return;
      if (result) setFeedback(formatDictionaryResult(result).replace(/\*\*/g, ''));
      else {
        const status = await ipcClient.getDictionaryStatus();
        if (request !== generation.current) return;
        setNeedsDictionary(!status.exists);
        setFeedback(status.exists ? `本地字典未找到「${props.text}」` : '尚未配置本地字典。');
      }
    } catch (error) {
      if (request === generation.current) {
        setNeedsDictionary(Boolean((error as { needsDictionary?: boolean }).needsDictionary));
        setFeedback((error as Error).message || '查询失败，请重试');
      }
    } finally {
      if (request === generation.current) setLoading(false);
    }
  };

  const selectDictionary = async (): Promise<void> => {
    try {
      const result = await ipcClient.selectDictionaryFile();
      if (result.error) throw new Error(result.error);
      if (!result.canceled) await lookup();
    } catch (error) {
      setFeedback((error as Error).message || '字典配置失败');
    }
  };

  return <ContextualBubble {...props}
    onDictionaryLookup={() => void lookup()} dictLoading={loading}
    dictionaryFeedback={feedback} onSelectDictionary={needsDictionary ? () => void selectDictionary() : undefined}
  />;
};

export default SubtitleLookupBubble;
