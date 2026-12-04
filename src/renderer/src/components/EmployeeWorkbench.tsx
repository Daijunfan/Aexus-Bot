import { useEffect, useRef, type ReactNode } from 'react'
import { FileWorkspace } from './FileWorkspace'
import { EmployeeTerminal } from './EmployeeTerminal'

export const WORKBENCH_APPROVAL_DOCK_EVENT = 'aexus:workbench-approval-dock-changed'

export type EmployeeWorkbenchProps = {
  employee: string
  settingsRevision?: number
  explorerWidth?: number
  terminalHeight?: number
  explorerCollapsed?: boolean
  explorerTreeCollapsed?: boolean
  active?: boolean
  autoOpenTerminal?: boolean
  terminalReady?: boolean
  onAttachImage: (path: string) => void
  children: ReactNode
}

export function EmployeeWorkbench({
  employee,
  settingsRevision,
  explorerWidth,
  terminalHeight,
  explorerCollapsed,
  explorerTreeCollapsed,
  active = true,
  autoOpenTerminal = true,
  terminalReady = true,
  onAttachImage,
  children,
}: EmployeeWorkbenchProps) {
  const dockRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    window.dispatchEvent(new CustomEvent(WORKBENCH_APPROVAL_DOCK_EVENT))
    return () => {
      window.dispatchEvent(new CustomEvent(WORKBENCH_APPROVAL_DOCK_EVENT))
    }
  }, [employee])

  return (
    <div
      className="employee-workbench"
      data-explorer-collapsed={explorerCollapsed ? 'true' : undefined}
      data-tree-collapsed={explorerTreeCollapsed ? 'true' : undefined}
    >
      <FileWorkspace
        active={active}
        settingsRevision={settingsRevision}
        explorerWidth={explorerWidth}
        explorerCollapsed={explorerCollapsed}
        explorerTreeCollapsed={explorerTreeCollapsed}
        bottomPanel={
          <EmployeeTerminal
            active={active}
            settingsRevision={settingsRevision}
            autoOpen={autoOpenTerminal}
            ready={terminalReady}
            terminalHeight={terminalHeight}
            key={'terminal-' + employee}
            employee={employee}
          />
        }
        onAttachImage={onAttachImage}
        key={'files-' + employee}
        employee={employee}
      >
        {children}
        <div
          ref={dockRef}
          className="agent-requests workbench-agent-requests"
          data-workbench-approval-dock={employee}
        />
      </FileWorkspace>
    </div>
  )
}
export default EmployeeWorkbench
