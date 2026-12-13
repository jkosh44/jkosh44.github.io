---
layout: post
title:  "Addressing Head-of-Line Blocking in Raft"
published: true
---

Raft[^raft] is one of the most popular choices for replication in distributed systems and databases. So popular, in fact, that there have been talks arguing that it shouldn't be the default anymore[^enough]. Raft falls under the consensus family of replication algorithms. The power of consensus is that it (somewhat) easily allows us to consistently replicate state machines, not just rows in a database, in the presence of failing replicas. Each replica has a copy of some state machine, operations are replicated among them, and each replica applies the operations to the state machines independently. Consensus guarantees that as long as the operations are deterministic, each replica will reach the same state. Among consensus algorithms, Raft is one of the most popular because of its simplicity. It was designed specifically to be simpler than Paxos[^paxos].

While this post will focus on Raft, the content likely applies to many (maybe all?) other consensus algorithms. Part of what allows Raft to provide its guarantees is that each replica applies each operation sequentially with no concurrency[^umactually]. This may sound like it makes high throughput hard to achieve in Raft-based systems, and that's because it is! Systems that need high throughput are generally forced to shard/partition their state machines and run multiple Raft groups in parallel. In practice this can work very well and allow systems to get relatively high throughput.

![Data partitioned across many replicated state machines](/assets/img/raft-head-of-line-blocking/sharded-raft-groups.png)

*Figure from Diego Ongaro's [Raft dissertation](https://github.com/ongardie/dissertation), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), converted to PNG.*

What about a single operation that is very slow? While shard `s` is applying a slow operation, other shards can continue to make progress, but applying all operations in `s` is blocked until the slow operation completes. This phenomenon is referred to as head-of-line blocking, the entry at the head of a queue blocks everything behind it. This blog post will focus on different ways of solving this problem in Raft.

This blog post assumes you have some basic understanding of Raft, but for those that need a very quick refresher, here are the important and relevant bits (somewhat simplified).

- Each replica maintains a durable ordered log of entries, where each entry is an operation.
- Exactly one replica is elected as a leader at a time.
- Leaders can accept new operations, append the operation to the log, and send the operations and log index to all other replicas.
- After a quorum (majority) of replicas have durably appended the entry to the log, the entry is considered to be committed.
- After an entry is committed, each replica applies that entry to its local copy of the state machine.

![Replicated state machine architecture](/assets/img/raft-head-of-line-blocking/replicated-state-machine.png)

*Figure from Diego Ongaro's [Raft dissertation](https://github.com/ongardie/dissertation), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), converted to PNG.*

Consider a Raft group that is replicating a durable hash map, with the following two operations: 

- `Read(key) -> value`
- `Set(key, value)`

Now imagine we wanted to add a new operation, `DownloadAndSet(url)`, that downloads keys and values over the network and inserts them into the hash map. Let's assume that we have a fast way to insert all of the downloaded keys into our hash map after they've been downloaded. Let's also assume that the data behind a URL never changes or is deleted, so every replica that downloads it gets the same bytes. How can we implement this download operation without suffering from head-of-line blocking? While we're using a specific example, the approaches that we discuss can generalize to any operation that has the following shape.

1. Slow-running task that does not conflict with other entries, i.e. is commutative with other operations.
2. Fast task that does conflict with other entries, i.e. is not commutative with other operations.

Downloading data over the network can commute with all of our other operations. Reading and writing to the hash map doesn't affect the results of our download and vice versa. Writing the data from the download into the hash map does not commute with our other operations. Processing `Set(key, value)` first then `DownloadAndSet(url)` will result in a different state than processing `DownloadAndSet(url)` first then `Set(key, value)` if the downloaded data contains `key`. This is what makes solving this issue so tricky. If we could guarantee that no other operation reads or writes any downloaded key, then it would commute and we could safely run it in the background and move on.

# Naive Approach

The naive approach is to do nothing. Treat our new operation the same as any other and run the whole thing sequentially in the apply step. We download and write all of our data in apply, and all other reads and writes wait for the download to complete. The benefit of this approach is simplicity, you don't need to do anything special. The downside is that it doesn't solve our problem. Latency for all other operations is destroyed as they have to wait to download potentially large amounts of data over the network. Depending on how much data we need to download and the bandwidth of our connection, reads and writes can be blocked for seconds to minutes. For most applications this is a non-starter. Some applications could potentially tolerate this slowdown, especially if the operation is rare enough.

```mermaid
sequenceDiagram
    participant C as Client
    participant R as Replica (apply step)
    participant U as URL
    C->>R: DownloadAndSet(url)
    R->>U: Download
    C->>R: Set(key, value)
    Note over R: Set waits behind the download
    U-->>R: Keys and values
    R->>R: Write downloaded data
    R->>R: Apply Set(key, value)
```

# Entry Piggyback

Let's take a step back. Most Raft-based applications receive their data over the network, so how do they avoid those network transfers blocking other operations? They put the data itself in the log entry. Receiving data and building log entries can be done concurrently with applying committed entries. Maybe we can use a similar approach for our download operation and put the downloaded data into the Raft entry. This would look something like the following:

1. Leader receives `DownloadAndSet(url)` request.
2. Leader downloads data locally.
3. Leader creates a log entry `DownloadedData((keys, values))` and appends it to its local log.
4. Leader replicates `DownloadedData((keys, values))` normally.
5. Replicas apply `DownloadedData((keys, values))` by writing keys and values into their local hash map.

```mermaid
sequenceDiagram
    participant C as Client
    participant L as Leader
    participant F as Followers
    participant U as URL
    C->>L: DownloadAndSet(url)
    L->>U: Download
    C->>L: Set(key, value)
    L->>F: Replicate Set(key, value)
    F-->>L: Acknowledge
    Note over L,F: Set is committed
    L->>L: Apply Set
    L-->>C: Response
    L->>F: Send commit index
    F->>F: Apply Set
    U-->>L: Keys and values
    L->>F: Replicate DownloadedData((keys, values))
    F-->>L: Acknowledge
    Note over L,F: Committed
    L->>L: Apply
    L->>F: Send commit index
    F->>F: Apply
```

So we've solved our problem, right? Well, technically yes. Reads and writes can be applied concurrently to our download, and we've removed head-of-line blocking from the apply step. We've essentially converted the `DownloadAndSet` operation into a normal `Set` operation at the leader. If the data we're downloading is small, then this is a perfectly reasonable and good approach. If the data is not small, then this approach starts to break down. Imagine that we're downloading 250 GB of data. Then we need a single log entry that is 250 GB, which has many drawbacks. 

The first issue is write and space amplification. The download needs to be written once to the Raft log and again to the state machine. So each machine needs double the space of the actual download. This is true for normal writes too, but normally they're small enough that you can compact more frequently, which allows you to set a ceiling on how much extra space you need.

Another issue is that this approach is generally slower than the previous one to apply the data onto all replicas. In the previous approach all replicas were downloading the data concurrently. In this approach the leader first downloads the entire data set, then the followers need to download it from the leader.

Large entries also do not work well with retries. If a leader failure, dropped connection, or other error interrupts the transfer of a 250 GB log entry, it has to start over from the beginning.

Finally, practically speaking, it's hard to implement. Many storage systems will just refuse to store a single row/entry above a certain size. Doing this correctly and in a performant manner is very difficult. This will either limit the existing storage solutions you can use for your log or force you to implement something custom yourself.

rqlite takes this approach, which they refer to as *Load*, when restoring from cloud storage[^rqlite] and even has a warning against large files.

> Under the covers *Automatic* Restore uses the *Load* approach described above, which means it can be memory-intensive if the database file is large i.e. 100MB in size or greater.

CockroachDB uses a similar approach to ingest SSTables into their LSM trees[^crdb], but they have a very clever optimization to avoid write and space amplification. The entire SSTable is included in a log entry, but before saving the log entry to disk, replicas rip the SSTable out, save it to disk, and only include a pointer to the SSTable in the log entry. Then when applying the entry, they simply create a hard link to the file that's already on disk, and they don't need a second copy. They still suffer from many of the other issues, which is why this isn't suitable for large files.

> It is explicitly a non-goal to deal with (overly) large proposals, as none of the Raft interfaces expect proposals of nontrivial size. It is not expected that sideloadable proposals will exceed a few MB in size.

We can also get around many of these limitations by chunking the data into multiple smaller log entries. However, this doesn't solve the write amplification problem and it introduces a new problem. It removes the atomicity of the operation; what happens if there's a failure after committing some subset of the chunked data? We either have to figure out how to pick up where we left off, undo the partial result, or accept that we've only partially applied the downloaded data.

In general I think this approach is very well suited for operations that are slow, but don't contain a lot of data. Do the slow operation outside of Raft on the leader, and replicate the results through the Raft log.

# Preload

That last approach had some good ideas. If we download our data outside of Raft, then it won't block other operations. However, it started to break down when we had to ship all that data through the Raft log. Can we copy that idea without all the drawbacks? Well, what if ALL replicas downloaded the data outside of Raft at the same time? Then we wouldn't have to put the data in the Raft log. This could look something like the following:

1. Leader receives `DownloadAndSet(url)` request.
2. Leader broadcasts the URL to all replicas.
3. All replicas download the data concurrently.
4. Once n replicas are done downloading, the leader replicates and commits a log entry `ApplyDownload(url)`.
5. Replicas apply `ApplyDownload(url)` by writing already downloaded keys and values into the local hash map. If a replica is missing the data, it has to finish downloading now.

```mermaid
sequenceDiagram
    participant C as Client
    participant L as Leader
    participant F as Followers
    participant U as URL
    C->>L: DownloadAndSet(url)
    L->>F: Broadcast url (outside of Raft)
    par Concurrently
        L->>U: Download
        F->>U: Download
        C->>L: Set(key, value)
        L->>F: Replicate Set(key, value)
        F-->>L: Acknowledge
        Note over L,F: Set is committed
        L->>L: Apply Set
        L-->>C: Response
        L->>F: Send commit index
        F->>F: Apply Set
        U-->>L: Keys and values
        U-->>F: Keys and values
    end
    F-->>L: Done downloading
    Note over L: n replicas are done
    L->>F: Replicate ApplyDownload(url)
    F-->>L: Acknowledge
    Note over L,F: Committed
    L->>L: Apply
    L->>F: Send commit index
    F->>F: Apply
```

We no longer need to ship large amounts of data through the Raft log. Each replica can perform the download in parallel. All replicas apply the `ApplyDownload(url)` operation at the same log index, so they each reach the same consistent state. Great, right? Well, unfortunately, we've created a whole new set of problems. 

How do we handle a node leaving the group mid-download? They need to stop the download and clean up their local state. How do we handle a node joining the group mid-download? They need to start downloading the data. How do we handle a leader failover mid-download? The new leader needs to take over tracking the downloads of followers. How do we handle failures mid-download? Imagine a shard replica restarts and sees some of this downloaded data on disk. Was it already applied in the state machine? Is it from a canceled download and needs to be cleaned up? Will the leader be reaching out shortly with an `ApplyDownload(url)` entry?

TiKV takes essentially this approach for importing and ingesting large amounts of SST files[^tikv]. The downloading is coordinated by a client, not the leader, though.

If only we had some algorithm that could help us consistently replicate this download operation across multiple replicas ... one that dealt with failures and changing group membership ... if only something like that existed ... oh wait, it does! It's called ... Raft. It makes perfect sense that we've introduced these problems; we've managed to remove the download operation from Raft, which also removes all of the guarantees that Raft provides. This is a frustrating situation to be in. One of the main selling points of using Raft, and other consensus algorithms, is that it solves an entire class of problems for us. Yet to have reasonable performance on our `DownloadAndSet`, we have to give up all those guarantees and re-solve it ourselves.

# Stage then Commit

Ok, I know what you're all thinking. The answer is obvious. We need a Raft group INSIDE our Raft group. One Raft group coordinates the downloads while the other Raft group coordinates all other operations[^inception].

Ok, slow down. I think we can actually do something a bit simpler here.

While walking my dog and thinking about this problem, I had an idea that I thought was original and a better solution than the existing approaches, which was the motivation for this post. After some research, I found out that it wasn't exactly original, but I still think it's good! And I arrived at the idea independently! 

![Mad Men "I thought of it first" meme](/assets/img/raft-head-of-line-blocking/madmen.jpeg)

The idea is to split the operation into two operations, each coordinated with its own log entry. We introduce three new log entry variants:

- `StageDownload(url)`
- `ApplyDownload(url)`
- `AbortDownload(url)`

Applying the `StageDownload(url)` entry starts a background thread/task to download the data from the URL. Applying the `ApplyDownload(url)` entry inserts the downloaded keys and values into the state machine and cleans up any local state. Applying the `AbortDownload(url)` entry cleans up the local state.

The full request then looks something like this:

1. Leader receives `DownloadAndSet(url)` request.
2. Leader replicates a `StageDownload(url)` entry through Raft.
3. All replicas download the data concurrently.
4. Leader waits for n replicas to finish downloading the data. 
5. Leader replicates an `ApplyDownload(url)` entry through Raft.
6. Replicas finish downloading data if they haven't already and write the downloaded keys and values into the hash map.

```mermaid
sequenceDiagram
    participant C as Client
    participant L as Leader
    participant F as Followers
    participant U as URL
    C->>L: DownloadAndSet(url)
    L->>F: Replicate StageDownload(url)
    F-->>L: Acknowledge
    Note over L,F: StageDownload is committed
    L->>F: Send commit index
    par In the background
        L->>U: Download
        F->>U: Download
        U-->>L: Keys and values
        U-->>F: Keys and values
    end
    Note over L,F: Other entries keep being applied
    F-->>L: Done downloading
    Note over L: n replicas are done
    L->>F: Replicate ApplyDownload(url)
    F-->>L: Acknowledge
    Note over L,F: ApplyDownload is committed
    L->>L: Apply
    L->>F: Send commit index
    F->>F: Apply
```

A leader can abort the request at any time before an `ApplyDownload(url)` by replicating an `AbortDownload(url)` entry through Raft.

If a new node is added to the group, they see that they have to download the data when replaying the log. When a node is removed from the group, they stop downloading the data and remove any already downloaded data. When a new leader is elected, they see that there's a `StageDownload(url)` log entry without a matching `ApplyDownload(url)` or `AbortDownload(url)` and finish the request.

This solves our head-of-line blocking issue for n replicas, while still leaning on Raft to provide all the guarantees of consensus. There are some boring in-the-weeds implementation details that need to be figured out, but I don't think any of them are particularly complicated. For example,

- How does the leader get download progress from the followers?
  - Followers could return progress in heartbeat responses.
  - The leader could poll followers.
- How does a replica know if there's an unfinished download if the log entry was compacted out of the log?
  - The state machine can durably track progress of any in-progress download.
- etc.

It turns out MongoDB actually does essentially this for index builds[^mongo]. They have a log entry that starts the index build process in a background thread, and a second log entry to finish the process and make the index visible. Naively, this problem cannot be correctly modeled as the two sub-problems I laid out at the top of the blog post.

1. Start index build from the current state of the table.
2. Make the index visible.

What about the writes that happen between (1) and (2)? They solve this in a clever way by addressing them in step (2). The actual process looks like this.

1. Start index build from the current state of the table. Index updates from new writes are buffered in a side table.
2. Drain the remaining side-table entries and make the index visible.

Kudos MongoDB.

This approach seems better in most ways than the [Preload](#preload) approach. So why don't more systems use it? Are there some downsides to this approach that I'm not seeing? Has anyone else used an approach like this with consensus algorithms? These are genuine questions. If you know the answers, then please reach out to me and let me know!

---

[^raft]: [https://raft.github.io/](https://raft.github.io/)
[^enough]: [https://transactional.blog/talk/enough-with-all-the-raft](https://transactional.blog/talk/enough-with-all-the-raft)
[^paxos]: [https://lamport.azurewebsites.net/pubs/lamport-paxos.pdf](https://lamport.azurewebsites.net/pubs/lamport-paxos.pdf)
[^umactually]: Um actually, there are variants and optimizations that do allow replicas to apply operations concurrently. That doesn't change the message of this blog post.
[^rqlite]: [Restore docs](https://rqlite.io/docs/guides/backup/#restoring-from-cloud-storage), [startup download code](https://github.com/rqlite/rqlite/blob/09ffffe/cmd/rqlited/main.go#L153-L181), [entry serialization code](https://github.com/rqlite/rqlite/blob/09ffffe/store/store.go#L3264-L3277), [entry replication code](https://github.com/rqlite/rqlite/blob/09ffffe9627b52bfe94171ccc908b56442c7a4dd/store/store.go#L1978-L2012)
[^inception]: I wrote this as a joke, but I actually think there might be an interesting idea here. A single Raft group could have multiple logs where the logs are applied concurrently.
[^mongo]: [code docs](https://github.com/mongodb/mongo/blob/master/src/mongo/db/index_builds/README.md), [user docs](https://www.mongodb.com/docs/manual/core/index-creation/#std-label-index-build-process)
[^crdb]: [https://github.com/cockroachdb/cockroach/blob/master/docs/RFCS/20170601_raft_sstable_sideloading.md](https://github.com/cockroachdb/cockroach/blob/master/docs/RFCS/20170601_raft_sstable_sideloading.md)
[^tikv]: [https://github.com/pingcap/tidb/blob/master/br/docs/cn/2019-09-17-design-of-reorganize-importSST-to-TiKV.md](https://github.com/pingcap/tidb/blob/master/br/docs/cn/2019-09-17-design-of-reorganize-importSST-to-TiKV.md)

<script type="module">
  import mermaid from "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs";

  for (const code of document.querySelectorAll("code.language-mermaid, .language-mermaid code")) {
    const diagram = document.createElement("div");
    diagram.className = "mermaid";
    diagram.textContent = code.textContent;
    (code.closest("div.language-mermaid") || code.parentElement).replaceWith(diagram);
  }

  mermaid.initialize({ startOnLoad: false });
  await mermaid.run();
</script>
