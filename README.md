# Slurm for Raycast

Watch and manage [Slurm](https://slurm.schedmd.com/) jobs on one or more HPC clusters from [Raycast](https://www.raycast.com/): where your jobs stand in the queue, how busy their GPUs are, and which nodes are free.

[Install from the Raycast Store](https://www.raycast.com/p-koenig/slurm)

Nothing is installed on the cluster. The extension runs stock Slurm commands (`squeue`, `scontrol`, `sstat`, `sshare`, `sprio`, `scancel`) over SSH, using the hosts already in your `~/.ssh/config`.

## Features

- **Your jobs and everyone's**, across all active clusters, with live GPU utilization and GPU memory for running jobs, time left, and time to start for pending ones
- **Queue insight**: your place in line, Slurm's estimated start, which of your other jobs are ahead, fairshare per account and QoS, and unfinished dependencies
- **One-screen job detail** with a per-GPU utilization chart, plus CPU and RAM for your own jobs
- **Node utilization**: GPU availability per node, a per-cluster overview chart, and a drill-down into who is running what on a node
- **Hardware overview** grouped by node type, with per-node allocation
- **Menu bar** with running and pending counts and the time left on each job
- Everything refreshes quietly in the background

## Requirements

- SSH access to one or more Slurm clusters
- Each cluster defined as a `Host` entry in `~/.ssh/config`

## Getting Started

1. Install **Slurm** from the Raycast Store.
2. Open **Select Clusters** and press `↵` on each cluster you want to follow. If a password or 2FA prompt is needed, a Terminal window opens: log in there, then return to Raycast.
3. Use any other command; it covers all active clusters.

## Commands

| Command             | What it shows                                                                      |
| ------------------- | ---------------------------------------------------------------------------------- |
| **My Slurm Jobs**   | Your jobs: queue position, estimated start, live GPU usage, time left, cancel      |
| **All Slurm Jobs**  | Every job on the active clusters, with the same details                            |
| **HPC Util**        | GPU availability and utilization per node, a cluster overview, and node drill-down |
| **HPC Info**        | Node types (CPUs, memory, GPUs) and how much of each is allocated                  |
| **Slurm Menu Bar**  | Running and pending job counts in the macOS menu bar                               |
| **Select Clusters** | Choose clusters and manage their SSH connections                                   |

## Preferences

| Preference          | Default | Description                                                                              |
| ------------------- | ------- | ---------------------------------------------------------------------------------------- |
| **Session Timeout** | `12h`   | How long the SSH connection stays open after the last command (OpenSSH `ControlPersist`) |

## How It Works

- **One SSH connection per cluster.** The extension opens an OpenSSH ControlMaster once and reuses it, so every view after the first loads instantly. **Select Clusters** toggles clusters without closing the connection; `⌘⇧X` (**Disconnect**) closes it.
- **GPU usage** comes from `sstat` for your own jobs. Sites that run a GPU monitoring dashboard on the login node exposing `/api/nodes` and `/api/jobs` get utilization for everyone's jobs as well. Clusters without one simply show less.
- **Queue insight** combines `squeue` (priority order, estimated start), `sshare` (fairshare per association) and `sprio`. Everything degrades gracefully when a site disables one of them.

## Compatibility

Works with stock Slurm 20.11 or newer, whatever your login shell. Slurm may come from a `module load slurm` or a login profile, and the extension ignores personal Slurm settings such as `SLURM_TIME_FORMAT`. Where a cluster restricts something, the view says why instead of staying empty. This covers hidden jobs or fairshare (`PrivateData`), first-come-first-served scheduling, missing start estimates, and live metrics not being allowed.

Known limits:

- Federated / multi-cluster setups (`sbatch -M`): only the cluster the login node belongs to is shown. Add one SSH alias per cluster instead.
- GPUs must be configured as the `gpu` GRES (typed, untyped and MIG all work). Shards, MPS and site-specific GRES names show no GPU figures.
- Live CPU / RAM in the job detail needs `srun --overlap` from the login node (Slurm 20.11 or newer), and is only available for your own jobs.

## Development

```bash
npm install
npm run dev                         # live-reload in Raycast
RAYCAST_SLURM_DEMO=1 npm run dev    # demo mode: fake clusters, no SSH
npm run lint
npm run build
```

Demo mode serves made-up clusters through the real parsers, so the whole UI can be explored without cluster access. [`CLAUDE.md`](CLAUDE.md) documents the architecture and the Slurm quirks the parsers handle.

A native macOS menu-bar port lives in [p-koenig/slurmbar](https://github.com/p-koenig/slurmbar) (work in progress).

## License

[MIT](LICENSE)
