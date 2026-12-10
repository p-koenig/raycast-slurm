import { useEffect, useMemo, useState } from "react";
import {
  Action,
  ActionPanel,
  Alert,
  Icon,
  Keyboard,
  LaunchType,
  List,
  Toast,
  confirmAlert,
  launchCommand,
  showToast,
  updateCommandMetadata,
  useNavigation,
} from "@raycast/api";
import { usePoll } from "./lib/live";
import { useCachedPromise } from "@raycast/utils";
import { cancelJob, listJobs, type Job } from "./lib/slurm";
import { matchesQuery } from "./lib/search";
import { useActiveHosts, useSlurmUsers } from "./lib/session";
import { fetchPerCluster, type ClusterResult } from "./lib/multi";
import { ClusterAuthRow } from "./lib/components/ClusterAuthRow";
import { JobDetailView } from "./lib/components/JobDetailView";
import { showSshErrorToast } from "./lib/errors";
import {
  ClusterFilterDropdown,
  FILTER_ALL,
  applyClusterFilter,
  partitionsByCluster,
} from "./lib/components/ClusterFilter";
import { fitSubtitleToRow, stateColor } from "./lib/format";
import { jobRowAccessories } from "./lib/row-ui";
import { useJobsUsage } from "./lib/use-job-usage";
import type { JobUsage } from "./lib/job-usage";
import { type QueueSnapshot, dependencyTargets, queueStanding, userStanding } from "./lib/queue";
import { estStartOf, useQueueSnapshots } from "./lib/use-queues";

// Render jobs in bounded pages so a large queue (e.g. a big array-job fan-out)
// can't instantiate enough List.Items at once to exhaust the Raycast worker heap.
const PAGE_SIZE = 100;

export default function ManageJobs() {
  const { hosts, isLoading: hostsLoading } = useActiveHosts();
  const { users, isLoading: usersLoading } = useSlurmUsers(hosts);
  const [filter, setFilter] = useState<string>(FILTER_ALL);
  const [searchText, setSearchText] = useState("");
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  const usersKey = useMemo(() => JSON.stringify(hosts.map((h) => [h, users[h] ?? ""])), [hosts, users]);
  const ready = hosts.length > 0 && hosts.every((h) => !!users[h]);

  const {
    data: results,
    isLoading: jobsLoading,
    revalidate,
  } = useCachedPromise(
    async (key: string) => {
      const pairs = JSON.parse(key) as Array<[string, string]>;
      const list = pairs.map(([h]) => h).filter(Boolean);
      return fetchPerCluster<Job[]>(list, (h) => listJobs(h, users[h] ?? ""));
    },
    [usersKey],
    { execute: ready, keepPreviousData: true },
  );

  // Live GPU util / VRAM for running jobs (job-usage.ts).
  const usage = useJobsUsage(results as ClusterResult<Job[]>[] | undefined, users);

  // Queue standing (priorities, fairshare, position) for the pending rows and
  // the per-cluster header. Fetched only for clusters where you have something
  // pending, on a slower tick — priorities move on the scheduler's cadence, and
  // a failure here must never hide the job list, so errors are swallowed.
  const queues = useQueueSnapshots(results as ClusterResult<Job[]>[] | undefined);

  usePoll(revalidate, 10_000, ready);

  // Aggregate command subtitle — derived in render so we can key the side
  // effect on the *string*, not on the upstream object refs which churn
  // every revalidation tick even when the displayed value is unchanged.
  const subtitle = useMemo(() => {
    if (!hosts.length) return "";
    const all = (results ?? []).flatMap((r) => (r.ok ? r.data : []));
    return `${hosts.join(",")} — ${formatCounts(countByState(all))}`;
  }, [hosts, results]);

  useEffect(() => {
    void updateCommandMetadata({ subtitle });
  }, [subtitle]);

  const partitionsPerCluster = useMemo(
    () => partitionsByCluster<Job>((results ?? []) as ClusterResult<Job[]>[], (j) => j.partition),
    [results],
  );

  const filtered = useMemo(
    () => applyClusterFilter<Job>((results ?? []) as ClusterResult<Job[]>[], filter, (j) => j.partition),
    [results, filter],
  );

  // Reset to the first page whenever the dataset, filter, or search changes.
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [usersKey, filter, searchText]);

  if (!hostsLoading && hosts.length === 0) {
    return <NoHostView />;
  }

  // Spinner only for the first load; background ticks update silently.
  const isLoading = hostsLoading || usersLoading || (jobsLoading && !results);
  const allFailures = (results ?? []).filter((r) => !r.ok);
  const okClusters = filtered.filter((r): r is Extract<ClusterResult<Job[]>, { ok: true }> => r.ok);

  // We filter the full in-memory dataset ourselves (List filtering disabled) so
  // search spans every job, not just the currently-paginated rows. Flatten the
  // matches in cluster order, then slice to the visible page and regroup into
  // sections — this bounds how many List.Items exist in the tree at once.
  const flat: { host: string; job: Job }[] = [];
  const matchesPerHost = new Map<string, number>();
  for (const r of okClusters) {
    for (const job of r.data) {
      if (!matchesQuery(jobHaystack(r.host, job), searchText)) continue;
      flat.push({ host: r.host, job });
      matchesPerHost.set(r.host, (matchesPerHost.get(r.host) ?? 0) + 1);
    }
  }
  const totalJobs = flat.length;
  const shownByHost = new Map<string, Job[]>();
  for (const { host, job } of flat.slice(0, visibleCount)) {
    const arr = shownByHost.get(host);
    if (arr) arr.push(job);
    else shownByHost.set(host, [job]);
  }

  return (
    <List
      isLoading={isLoading}
      filtering={false}
      onSearchTextChange={setSearchText}
      searchBarPlaceholder="Search jobs across clusters…"
      navigationTitle="My Jobs"
      pagination={{
        pageSize: PAGE_SIZE,
        hasMore: visibleCount < totalJobs,
        onLoadMore: () => setVisibleCount((c) => c + PAGE_SIZE),
      }}
      searchBarAccessory={
        <ClusterFilterDropdown tooltip="Filter" value={filter} onChange={setFilter} clusters={partitionsPerCluster} />
      }
    >
      {allFailures.map((r) =>
        !r.ok ? <ClusterAuthRow key={`err:${r.host}`} host={r.host} info={r.error} onReauth={revalidate} /> : null,
      )}

      {totalJobs === 0 && allFailures.length === 0 && !isLoading ? (
        <List.EmptyView
          title="No jobs"
          description="No queued or running jobs on any active cluster."
          icon={Icon.Tray}
        />
      ) : null}

      {okClusters.map((r) => {
        const jobs = shownByHost.get(r.host);
        if (!jobs || jobs.length === 0) return null;
        const queue = queues[r.host];
        return (
          <List.Section
            key={r.host}
            title={r.host}
            subtitle={[`${matchesPerHost.get(r.host) ?? 0} jobs`, fairshareSummary(queue, users[r.host] ?? "")]
              .filter(Boolean)
              .join(" · ")}
          >
            {jobs.map((job) => (
              <JobItem
                key={`${r.host}:${job.jobId}`}
                job={job}
                host={r.host}
                queue={queue}
                usage={usage[r.host]?.[job.jobId] ?? null}
                onCancelled={revalidate}
              />
            ))}
          </List.Section>
        );
      })}
    </List>
  );
}

// Fields the search bar matches against — mirrors the old List.Item `keywords`.
function jobHaystack(host: string, job: Job): string {
  return [host, job.jobId, job.partition, job.state, job.name, job.user ?? "", job.reasonOrNodeList].join(" ");
}

// "fairshare 0.020 · 4/4" — your fairshare and its rank among the users who
// currently have competing pending jobs on this cluster.
function fairshareSummary(queue: QueueSnapshot | undefined, user: string): string {
  if (!queue || !user) return "";
  const s = userStanding(queue, user);
  if (s.fairshare == null) return "";
  const rank = s.rank != null && s.rivals > 1 ? ` · ${s.rank}/${s.rivals}` : "";
  return `fairshare ${s.fairshare.toFixed(3)}${rank}`;
}

// The queue chip on a pending row, replacing the reason chip: "#4/10" when it
// competes on priority, "after 61933" when it waits on a dependency. Priority
// goes to the tooltip; the estimated start is the row's time chip.
function queueTag(queue: QueueSnapshot | undefined, job: Job): { value: string; tooltip: string } | null {
  if (!queue || !job.state.toUpperCase().startsWith("PENDING")) return null;
  const st = queueStanding(queue, job.jobId);
  if (!st) return null;
  const deps = dependencyTargets(queue, st.job.dependency);
  if (deps.length) {
    return {
      value: `after ${deps.map((d) => d.jobId).join(", ")}`,
      tooltip: `Waiting for ${deps.map((d) => `${d.jobId} (${d.status})`).join(", ")}`,
    };
  }
  if (st.position == null) return null;
  const prio = st.job.priority != null ? st.job.priority.toLocaleString("en-US") : "?";
  return {
    value: `#${st.position}/${st.of}`,
    tooltip: `Position ${st.position} of ${st.of} in ${st.job.partition} · priority ${prio}`,
  };
}

function JobItem({
  job,
  host,
  queue,
  usage,
  onCancelled,
}: {
  job: Job;
  host: string;
  queue: QueueSnapshot | undefined;
  usage: JobUsage | null;
  onCancelled: () => void;
}) {
  const { push } = useNavigation();

  const qt = queueTag(queue, job);
  const { accessories, texts } = jobRowAccessories({
    ...job,
    user: undefined,
    reason: job.reasonOrNodeList,
    queueTag: qt,
    estStart: estStartOf(queue, job.jobId),
    usage,
  });
  const rowTexts = [job.jobId, ...texts];

  return (
    <List.Item
      title={job.jobId}
      // The job name is the only element Raycast lets overflow, so truncate it
      // against the row's character budget (title + accessories). This keeps the
      // accessories (e.g. the GPU tag) visible and shortens the name instead.
      subtitle={fitSubtitleToRow(job.name, rowTexts)}
      keywords={[host, job.partition, job.state, job.name, job.reasonOrNodeList]}
      icon={{ source: Icon.Hammer, tintColor: stateColor(job.state) }}
      accessories={accessories}
      actions={
        <ActionPanel>
          <Action
            title="View Details"
            icon={Icon.Eye}
            onAction={() => push(<JobDetailView host={host} jobId={job.jobId} owned />)}
          />
          <ActionPanel.Section>
            <Action.CopyToClipboard
              title="Copy Job ID"
              content={job.jobId}
              shortcut={{ modifiers: ["cmd"], key: "." }}
            />
            <Action
              title="Cancel Job"
              icon={Icon.Stop}
              style={Action.Style.Destructive}
              shortcut={Keyboard.Shortcut.Common.Remove}
              onAction={async () => {
                const ok = await confirmAlert({
                  title: `Cancel job ${job.jobId} on ${host}?`,
                  message: job.name,
                  icon: Icon.Stop,
                  primaryAction: { title: "scancel", style: Alert.ActionStyle.Destructive },
                });
                if (!ok) return;
                try {
                  await cancelJob(host, job.jobId);
                  await showToast({ style: Toast.Style.Success, title: `Cancelled ${job.jobId}` });
                  onCancelled();
                } catch (err) {
                  await showSshErrorToast(err, host, `Cancel ${job.jobId}`);
                }
              }}
            />
          </ActionPanel.Section>
        </ActionPanel>
      }
    />
  );
}

function NoHostView() {
  return (
    <List>
      <List.EmptyView
        title="No active clusters"
        description="Select one or more clusters first."
        icon={Icon.Plug}
        actions={
          <ActionPanel>
            <Action
              title="Open Select Clusters"
              icon={Icon.List}
              onAction={() => launchCommand({ name: "select-cluster", type: LaunchType.UserInitiated })}
            />
          </ActionPanel>
        }
      />
    </List>
  );
}

function countByState(jobs: Job[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const j of jobs) out[j.state] = (out[j.state] ?? 0) + 1;
  return out;
}

function formatCounts(counts: Record<string, number>): string {
  const order = ["RUNNING", "PENDING", "COMPLETING"];
  const parts: string[] = [];
  for (const k of order) {
    if (counts[k]) parts.push(`${k[0]}${counts[k]}`);
  }
  for (const [k, v] of Object.entries(counts)) {
    if (!order.includes(k)) parts.push(`${k[0]}${v}`);
  }
  return parts.join("·") || "idle";
}
