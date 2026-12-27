import React, {useEffect, useState} from 'react';
import {useEditor} from './store';
import {projectOpen, type OpenState} from './projectOpen';
import {Editor} from './Editor';
import {Start, type ProjectMeta} from './Start';

const META0 = {durationInFrames: 1, fps: 30, width: 1080, height: 1920};

// Top-level: Start screen is the home (new project + recent projects library).
// Opening or creating a project switches to the editor.
export const App: React.FC = () => {
  const {init, setProjectInfo} = useEditor();
  const [openState, setOpenState] = useState<OpenState>({});
  const [opener] = useState(() => projectOpen(setOpenState));
  const [loadedAt, setLoadedAt] = useState<string | null>(null);
  const [view, setView] = useState<'start' | 'editor'>('start');
  const [projects, setProjects] = useState<ProjectMeta[]>([]);

  const refresh = () =>
    fetch('/api/projects').then((r) => r.json()).then((l) => setProjects(Array.isArray(l) ? l : [])).catch(() => setProjects([]));

  // start with an empty project so the Start screen's uploads can compute meta
  useEffect(() => {
    init(META0, [], undefined, [], null, []);
    refresh();
    return opener.cancel;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openProject = (id: string) => opener.open(id, (p) => {
    setLoadedAt(p.updatedAt ?? '');
    init(META0, p.captions ?? [], p.accentColor, p.clips ?? [], p.music ?? null, p.brolls ?? [], p.brollAssets ?? []);
    setProjectInfo(id, p.name || '無題のプロジェクト');
    setView('editor');
  });

  // new project: Start already populated clips via upload; assign an id and go
  const newProject = () => {
    opener.cancel();
    setOpenState({});
    setLoadedAt(null);
    setProjectInfo(`p-${Date.now()}`, '無題のプロジェクト');
    setView('editor');
  };

  const backToStart = () => {
    init(META0, [], undefined, [], null, []); // clear for a fresh start
    refresh();
    setView('start');
  };

  if (view === 'start') return <Start openState={openState} projects={projects} onNew={newProject} onOpen={openProject} onRefresh={refresh} />;
  return <Editor loadedAt={loadedAt} onBackToStart={backToStart} />;
};
