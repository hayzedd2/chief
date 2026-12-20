import { ArrowDown, ChevronDown, CircleAlert, Folder, FolderOpen } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Composer } from '@/components/Composer';
import { ProjectDrawer } from '@/components/ProjectDrawer';
import { ProjectPickerDialog } from '@/components/ProjectPickerDialog';
import { SessionHeader } from '@/components/SessionHeader';
import { SessionSidebar } from '@/components/SessionSidebar';
import { SidebarRevealTrigger } from '@/components/SidebarRevealTrigger';
import { Transcript } from '@/components/Transcript';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useChat } from '@/hooks/useChat';
import { groupEvents } from '@/lib/grouping';
import { loadRecentProjects, projectNameFromPath, rememberRecentProject } from '@/lib/project';

function deriveSessionTitle(items: ReturnType<typeof groupEvents>): string {
  const firstUser = items.find((item) => item.type === 'user');
  if (!firstUser || firstUser.type !== 'user') return 'New chat';
  const cleaned = firstUser.text.replace(/\s+/g, ' ').trim();
  return cleaned.length > 60 ? `${cleaned.slice(0, 60)}…` : cleaned;
}

export default function App() {
  const chat = useChat();
  const items = useMemo(() => groupEvents(chat.events), [chat.events]);
  const isEmpty = items.length === 0;
  const currentSummary = chat.currentSessionId
    ? chat.sessions.find((session) => session.id === chat.currentSessionId)
    : undefined;
  const sessionTitle = currentSummary?.title.trim() || deriveSessionTitle(items);

  const [defaultSidebarOpen] = useState(
    () => typeof window === 'undefined' || window.innerWidth >= 1024,
  );
  const [attachments, setAttachments] = useState<string[]>([]);
  const [filesOpen, setFilesOpen] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [projectPickerOpen, setProjectPickerOpen] = useState(false);
  const [recentProjects, setRecentProjects] = useState<string[]>(() => loadRecentProjects());

  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
    stickToBottomRef.current = true;
    setShowScrollBottom(false);
  }, []);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distance < 80;
    stickToBottomRef.current = nearBottom;
    setShowScrollBottom(!nearBottom);
  }, []);

  useEffect(() => {
    setAttachments([]);
    stickToBottomRef.current = true;
    setShowScrollBottom(false);
  }, [chat.currentSessionId]);

  useEffect(() => {
    if (!chat.projectRoot) return;
    setRecentProjects(rememberRecentProject(chat.projectRoot));
    setAttachments([]);
  }, [chat.projectRoot]);

  useEffect(() => {
    if (!isEmpty && stickToBottomRef.current) {
      scrollToBottom('auto');
    }
  }, [items, chat.active, isEmpty, scrollToBottom]);

  const handleAttach = useCallback((filePath: string) => {
    setAttachments((prev) => (prev.includes(filePath) ? prev : [...prev, filePath]));
  }, []);

  const handleNewChat = useCallback(() => {
    setAttachments([]);
    chat.newChat();
  }, [chat]);

  const handleOpenSession = useCallback(
    (id: string) => {
      void chat.openSession(id);
    },
    [chat],
  );

  const handleDeleteSession = useCallback(
    (id: string) => {
      void chat.deleteSession(id);
    },
    [chat],
  );

  const composer = (
    <Composer
      model={chat.model}
      models={chat.models}
      think={chat.think}
      active={chat.active}
      files={chat.files}
      attachments={attachments}
      onAttachmentsChange={setAttachments}
      onModelChange={chat.setModel}
      onThinkChange={chat.setThink}
      onRefreshFiles={chat.refreshFiles}
      onSend={chat.send}
      onStop={chat.stop}
      onNewChat={handleNewChat}
      onToggleFiles={() => setFilesOpen((prev) => !prev)}
      autoFocus={isEmpty}
    />
  );

  const projectBadge = (chat.projectName || 'project').charAt(0).toUpperCase();
  const projectLocked = Boolean(chat.currentSessionId);
  const otherRecentProjects = recentProjects
    .filter((root) => root !== chat.projectRoot)
    .slice(0, 6);

  return (
    <TooltipProvider delayDuration={250}>
      <SidebarProvider
        defaultOpen={defaultSidebarOpen}
        className="h-dvh max-h-dvh min-h-0 overflow-hidden bg-[#141414] text-[#e4e4e4]"
      >
        <SessionSidebar
          sessions={chat.sessions}
          currentSessionId={chat.currentSessionId}
          active={chat.active}
          onNewChat={handleNewChat}
          onOpenSession={handleOpenSession}
          onDeleteSession={handleDeleteSession}
        />

        <SidebarInset className="min-h-0 min-w-0 flex-1 overflow-hidden bg-[#141414]">
          <ResizablePanelGroup orientation="horizontal" className="min-h-0 flex-1">
            <ResizablePanel
              id="main-content"
              defaultSize={filesOpen ? '58' : '100'}
              minSize="30"
              className="flex min-h-0 min-w-0 flex-col"
              style={{ overflow: 'hidden' }}
            >
              {isEmpty ? (
                <div className="relative flex min-h-0 flex-1 overflow-hidden">
                  <div className="absolute top-3 left-3 z-20">
                    <SidebarRevealTrigger className="text-[#8c8c8c] hover:bg-[#222222] hover:text-[#e4e4e4]" />
                  </div>

                  <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-4 pt-8 pb-20">
                    <div className="flex w-full max-w-[760px] flex-col gap-5">
                      <h1
                        aria-label="chief"
                        className="pointer-events-none text-center text-6xl font-bold tracking-[-0.06em] text-[#2b2b2b] select-none sm:text-[5.5rem]"
                      >
                        chief
                      </h1>

                      {chat.serverError ? (
                        <div
                          role="alert"
                          className="flex items-start gap-2.5 rounded-lg border border-[#4a2b2b] bg-[#1e1616] px-3.5 py-2.5 text-xs text-[#e59393]"
                        >
                          <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                          <span className="break-words">{chat.serverError}</span>
                        </div>
                      ) : null}

                      {composer}

                      {/* Below-composer project row */}
                      <div className="flex flex-wrap items-center justify-between gap-3 px-1">
                        {projectLocked ? (
                          <button
                            type="button"
                            onClick={() => setFilesOpen((prev) => !prev)}
                            title={
                              chat.projectRoot
                                ? `This chat is locked to ${chat.projectRoot}`
                                : undefined
                            }
                            className="inline-flex items-center gap-2 rounded-md text-[13px] text-[#c7c7c7] transition-colors hover:text-white"
                          >
                            <span className="inline-flex size-5 items-center justify-center rounded-sm border border-[#3a3a3a] bg-[#2a2a2a] text-[11px] font-semibold text-[#d4d4d4]">
                              {projectBadge}
                            </span>
                            <span>{chat.projectName || 'project'}</span>
                          </button>
                        ) : (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <button
                                type="button"
                                disabled={chat.active}
                                title={chat.active ? 'Stop the current run to switch projects.' : 'Choose project folder'}
                                className="inline-flex items-center gap-2 rounded-md text-[13px] text-[#c7c7c7] transition-colors hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
                              >
                                <span className="inline-flex size-5 items-center justify-center rounded-sm border border-[#3a3a3a] bg-[#2a2a2a] text-[11px] font-semibold text-[#d4d4d4]">
                                  {projectBadge}
                                </span>
                                <span>{chat.projectName || 'project'}</span>
                                <ChevronDown className="size-3.5 text-[#7a7a7a]" aria-hidden="true" />
                              </button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="start" sideOffset={6} className="w-72">
                              <DropdownMenuLabel className="text-[11px] text-muted-foreground">
                                Project
                              </DropdownMenuLabel>
                              <DropdownMenuItem
                                disabled={chat.active}
                                onSelect={() => setProjectPickerOpen(true)}
                                className="gap-2 px-2.5 py-1.5 text-xs"
                              >
                                <FolderOpen className="size-3.5 text-muted-foreground" aria-hidden="true" />
                                Open folder...
                              </DropdownMenuItem>
                              {otherRecentProjects.length > 0 ? (
                                <>
                                  <DropdownMenuSeparator />
                                  <DropdownMenuLabel className="text-[11px] text-muted-foreground">
                                    Recent projects
                                  </DropdownMenuLabel>
                                  {otherRecentProjects.map((root) => (
                                    <DropdownMenuItem
                                      key={root}
                                      disabled={chat.active}
                                      onSelect={() => void chat.switchProject(root)}
                                      className="gap-2 px-2.5 py-1.5 text-xs"
                                    >
                                      <Folder className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                                      <span className="flex min-w-0 flex-col">
                                        <span className="truncate text-[#d4d4d4]">
                                          {projectNameFromPath(root) || root}
                                        </span>
                                        <span className="truncate font-mono text-[10px] text-muted-foreground">
                                          {root}
                                        </span>
                                      </span>
                                    </DropdownMenuItem>
                                  ))}
                                </>
                              ) : null}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        )}

                        {chat.projectRoot ? (
                          <span
                            className="truncate font-mono text-[12px] text-[#6d6d6d]"
                            title={chat.projectRoot}
                          >
                            {chat.projectRoot}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  <SessionHeader
                    projectName={chat.projectName}
                    title={sessionTitle}
                    tokens={chat.tokens}
                    connected={chat.connected}
                    think={chat.think}
                    filesOpen={filesOpen}
                    active={chat.active}
                    onToggleFiles={() => setFilesOpen((prev) => !prev)}
                    onToggleThink={() => chat.setThink(!chat.think)}
                    onNewChat={handleNewChat}
                  />

                  <div className="flex min-h-0 flex-1 overflow-hidden">
                    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                      <div
                        ref={scrollRef}
                        onScroll={handleScroll}
                        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden scrollbar-subtle"
                      >
                        <div className="mx-auto w-full max-w-[760px] px-4 pt-6 pb-8 sm:px-6">
                          <Transcript
                            items={items}
                            active={chat.active}
                            onDecision={chat.decide}
                          />
                        </div>
                      </div>

                      {/* Sticky bottom composer dock with floating scroll-to-bottom button anchored above it */}
                      <div className="relative z-10 shrink-0 bg-[#141414] px-4 pt-2 pb-3 sm:px-6 sm:pb-4">
                        {showScrollBottom ? (
                          <button
                            type="button"
                            onClick={() => scrollToBottom('smooth')}
                            aria-label="Scroll to bottom"
                            className="absolute bottom-full left-1/2 z-20 mb-3 inline-flex size-8 -translate-x-1/2 items-center justify-center rounded-full border border-[#3a3a3a] bg-[#1e1e1e] text-[#c7c7c7] shadow-md transition-colors hover:border-[#555555] hover:text-white"
                          >
                            <ArrowDown className="size-4" aria-hidden="true" />
                          </button>
                        ) : null}

                        <div className="mx-auto w-full max-w-[760px]">
                          {composer}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </ResizablePanel>

            {filesOpen ? (
              <>
                <ResizableHandle className="w-px bg-[#242424] after:w-1.5 hover:bg-[#4a4a4a] data-[separator=active]:bg-[#5a5a5a]" />
                <ResizablePanel
                  id="project-sidebar"
                  defaultSize="42"
                  minSize="22"
                  maxSize="72"
                  className="flex min-h-0 min-w-0 flex-col"
                  style={{ overflow: 'hidden' }}
                >
                  <ProjectDrawer
                    key={chat.projectRoot}
                    projectName={chat.projectName}
                    projectRoot={chat.projectRoot}
                    files={chat.files}
                    attachments={attachments}
                    onRefresh={chat.refreshFiles}
                    onAttach={handleAttach}
                    onClose={() => setFilesOpen(false)}
                  />
                </ResizablePanel>
              </>
            ) : null}
          </ResizablePanelGroup>
        </SidebarInset>

        <ProjectPickerDialog
          open={projectPickerOpen}
          currentRoot={chat.projectRoot}
          onOpenChange={setProjectPickerOpen}
          onSelect={chat.switchProject}
        />
      </SidebarProvider>
    </TooltipProvider>
  );
}
