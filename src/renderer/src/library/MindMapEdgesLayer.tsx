import { memo } from 'react';
import {
  sliceUtf16Safe,
  type ComputedMindMapEdge,
  type SummaryBracketGeometry,
} from './mindmapLayout';

export type MindMapEdgesLayerProps = {
  width: number;
  height: number;
  arrowMarkerId: string;
  fishboneSpines: Array<{ rootId: string; x1: number; y1: number; x2: number; y2: number }>;
  edges: ComputedMindMapEdge[];
  summaryBrackets: SummaryBracketGeometry[];
};

export const MindMapEdgesLayer = memo(function MindMapEdgesLayer({
  width,
  height,
  arrowMarkerId,
  fishboneSpines,
  edges,
  summaryBrackets,
}: MindMapEdgesLayerProps) {
  return (
    <svg className="mn-edges" width={width} height={height} aria-hidden="true">
      <defs>
        <marker
          id={arrowMarkerId}
          viewBox="0 0 10 10"
          refX="8"
          refY="5"
          markerWidth="6"
          markerHeight="6"
          orient="auto-start-reverse"
        >
          <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="var(--accent)" />
        </marker>
      </defs>

      {fishboneSpines.map((spine) => (
        <line
          key={`spine-${spine.rootId}`}
          x1={spine.x1}
          y1={spine.y1}
          x2={spine.x2}
          y2={spine.y2}
          className="mn-fishbone-spine"
          markerEnd={`url(#${arrowMarkerId})`}
        />
      ))}

      {edges.map((edge) => (
        <g key={edge.id}>
          {edge.taperPath && !edge.dashed ? (
            <path
              d={edge.taperPath}
              className="mn-edge-taper"
              fill={edge.color || 'var(--accent)'}
            />
          ) : (
            <path
              d={edge.d}
              className={edge.dashed ? 'mn-edge mn-edge-cross' : 'mn-edge'}
              style={
                !edge.dashed && edge.color
                  ? { stroke: edge.color, strokeWidth: edge.strokeWidth }
                  : undefined
              }
              markerEnd={edge.dashed ? `url(#${arrowMarkerId})` : undefined}
            />
          )}
          {edge.dashed && edge.label && (
            <text
              x={edge.midX}
              y={edge.midY - 5}
              textAnchor="middle"
              className="mn-edge-label"
            >
              {sliceUtf16Safe(edge.label, 32)}
            </text>
          )}
        </g>
      ))}

      {summaryBrackets.map((br) => (
        <g key={`summary-${br.id}`} className="mn-summary-bracket">
          <path d={br.bracePath} fill="none" stroke={br.color} strokeWidth={2.2} strokeLinecap="round" />
          {br.connectorPath && (
            <path
              d={br.connectorPath}
              fill="none"
              stroke={br.color}
              strokeWidth={1.6}
              strokeDasharray="4 4"
            />
          )}
          {br.title && (
            <text
              x={br.labelX}
              y={br.labelY + 4}
              textAnchor={br.side === 'right' ? 'start' : 'end'}
              fill={br.color}
              className="mn-edge-label"
            >
              {sliceUtf16Safe(br.title, 28)}
            </text>
          )}
        </g>
      ))}
    </svg>
  );
});
