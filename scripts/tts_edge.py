// 用 edge-tts 的多个中文发音人逐句合成配音（每角色一个发音人）。
// 用法：python scripts/tts_edge.py <jobs.json>
// jobs.json: [{ "text": "...", "voice": "zh-CN-XiaoxiaoNeural", "rate": "-5%", "pitch": "-10Hz", "out": "..." }]

import asyncio
import json
import sys
import edge_tts


async def one(job):
    comm = edge_tts.Communicate(
        job["text"],
        job["voice"],
        rate=job.get("rate", "+0%"),
        pitch=job.get("pitch", "+0Hz"),
    )
    await comm.save(job["out"])


async def main():
    with open(sys.argv[1], encoding="utf-8") as f:
        jobs = json.load(f)
    for i, job in enumerate(jobs):
        for attempt in range(3):
            try:
                await one(job)
                break
            except Exception as e:  # noqa: BLE001
                if attempt == 2:
                    print(f"FAIL {i}: {e}", file=sys.stderr)
                await asyncio.sleep(1.2 * (attempt + 1))
        print(f"{i+1}/{len(jobs)}", flush=True)


asyncio.run(main())
