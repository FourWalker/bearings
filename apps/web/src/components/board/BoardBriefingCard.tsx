import { useAtomValue } from "@effect/atom-react";
import type { BoardBriefing, EnvironmentId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { getDisplayModelName } from "~/components/chat/providerIconUtils";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { cn } from "~/lib/utils";
import { boardEnvironment } from "~/state/board";
import { useEnvironmentProviders } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";

import { Card, Muted } from "./BoardCard";
import { briefingSegments } from "./boardBriefing.logic";
import type { MessageResolver } from "~/i18n/messages";

const when = (ms: number, m: MessageResolver) =>
  formatRelativeTimeLabel(new Date(ms).toISOString(), m);

/**
 * Project Board fork: Tack's short daily briefing at the top of the Dashboard. It is its own read,
 * so the live cards around it never wait for the model.
 */
export function BoardBriefingCard(props: {
  readonly environmentId: EnvironmentId;
  readonly boardId: string;
  /** The page is in view: the board's first open of the day starts the day's briefing. */
  readonly seen: boolean;
}) {
  const m = useMessages();
  const gt = useGT();
  const query = useEnvironmentQuery(
    boardEnvironment.briefing({
      environmentId: props.environmentId,
      input: { boardId: props.boardId, seen: props.seen },
    }),
  );
  const refreshBriefing = useAtomCommand(boardEnvironment.refreshBriefing);
  const canRefresh = useAtomValue(
    boardEnvironment.refreshBriefing.permissionAtom(props.environmentId),
  );
  const providers = useEnvironmentProviders().get(props.environmentId);
  const [refreshing, setRefreshing] = useState(false);
  const data: BoardBriefing | null = query.data;
  const busy = refreshing || data?.running === true;

  const refresh = async () => {
    setRefreshing(true);
    await refreshBriefing({
      environmentId: props.environmentId,
      input: { boardId: props.boardId },
    });
    query.refresh();
    setRefreshing(false);
  };

  const modelName = (model: NonNullable<BoardBriefing["model"]>) => {
    const found = providers
      ?.find((provider) => provider.instanceId === model.instanceId)
      ?.models.find((candidate) => candidate.slug === model.model);
    return found ? getDisplayModelName(found, { preferShortName: true }) : model.model;
  };

  const meta = busy
    ? gt`Generating…`
    : data?.at != null
      ? data.model
        ? gt`${{ time: when(data.at, m) }} · ${{ model: modelName(data.model) }}`
        : when(data.at, m)
      : null;

  return (
    <Card
      title={gt`Tack briefing`}
      actions={
        <span className="flex items-center gap-1.5 font-normal normal-case tracking-normal">
          {meta === null ? null : <span className="text-muted-foreground text-xs">{meta}</span>}
          {data !== null && data.changes > 0 && !busy ? (
            <Badge variant="warning">
              {data.changes === 1
                ? gt`1 change since`
                : gt`${{ count: data.changes }} changes since`}
            </Badge>
          ) : null}
          {canRefresh ? (
            <Button
              size="xs"
              variant="outline"
              disabled={busy || data === null}
              onClick={() => void refresh()}
            >
              <RefreshCwIcon />
              {gt`Refresh briefing`}
            </Button>
          ) : null}
        </span>
      }
    >
      {data === null ? (
        query.error !== null ? (
          <p className="text-destructive text-sm">{query.error}</p>
        ) : (
          <Skeleton className="h-10" />
        )
      ) : data.text === null ? (
        <Muted>{busy ? gt`Tack is writing the first briefing.` : gt`No briefing yet.`}</Muted>
      ) : (
        <p className={cn("max-w-[75ch] text-sm", busy && "opacity-50")}>
          {briefingSegments(data.text).map((segment) =>
            segment.bold ? (
              <strong key={segment.at}>{segment.text}</strong>
            ) : (
              <span key={segment.at}>{segment.text}</span>
            ),
          )}
        </p>
      )}
      {data?.failed != null && !busy ? (
        <p className="text-destructive text-xs">
          {gt`The last run failed ${{ time: when(data.failed.at, m) }}: ${{ detail: data.failed.detail }}`}
        </p>
      ) : null}
      <p className="text-muted-foreground text-xs">
        {data?.daily === false
          ? gt`Written only when you refresh it; the daily run is off in Board Settings. The rest of this page is live and does not wait for it.`
          : gt`Written once a day when the board first opens. The rest of this page is live and does not wait for it.`}
      </p>
    </Card>
  );
}
