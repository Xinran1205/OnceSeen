"""Paired, synthetic ranking check. One in-memory search, two orders, no navigation."""

from contextlib import closing
from pathlib import Path
import secrets
import sys
from time import perf_counter_ns

root = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(root / "native"), str(root / "tests")]

from onceseen.memory import Memory
from test_memory import HOSTS, LOCAL, NOW, PARTS, QUESTION, TITLE, ms


DEV = [
    ("a17", TITLE, *PARTS),
    ("a31", "给 Agent 配长期记忆", "用日志留存任务进度。"),
    ("a32", "Agent 的长期记忆怎么清理", "旧事件到期后重新计算。"),
    ("a33", "长期记忆与 Agent 的检索", "支持分词和向量方法。"),
]

# Independent families. Each answer is the one-based visit and paragraph
# (zero for the title). No answer or task ID is passed to the search engine.
HOLDOUT = [
    ("H1", "帮我找一下《给木偶缝一件雨衣》", [
        ("a1", "给木偶缝一件雨衣", "我把旧伞面摊开，在上面描出袖口。"),
        ("b1", "木偶戏的后台", "幕布后面挂着一排小戏服。"),
    ], (1, 0)),
    ("H2", "上周看过几篇轮渡日记，想找北岸那班早船上有人用蓝布包着一把提琴的那段", [
        ("a1", "渡口日记·南岸早班", "早船离开南岸时，卖花人把一把提琴连同蓝布包一起放在脚边。"),
        ("a2", "渡口日记·北岸晚班", "北岸的晚船停了半小时。一个男孩揭开蓝布，取出一把提琴。"),
        ("a3", "渡口日记·北岸早班", "北岸的早船上只有七个乘客。", "靠窗的老人用蓝布包着一把提琴，琴头从布角露了出来。"),
        ("a4", "渡口日记·北岸晨雾", "北岸早船穿过雾带，水手给一筐青梨盖上蓝布。"),
        ("a5", "渡口日记·琴声", "从北岸回来的早船上，有个姑娘把提琴装进了红色的硬壳箱。"),
    ], (3, 2)),
    ("H3", "《菜市场的收摊铃》我看过两次，找 12 月 25 日看到的那一份，写鱼贩收秤的地方", [
        ("a1", "菜市场的收摊铃", "铃声从二楼传下来。", "鱼贩收秤前把最后一条鲫鱼放回了水盆。"),
        ("b1", "菜市场的收摊铃", "铃声从二楼传下来。", "鱼贩收秤前把最后一条鲫鱼放回了水盆。"),
    ], (2, 2)),
    ("H4", "写山顶气象站那篇，开头提过一只橘猫，我想看他们怎么给结冰的风杯除冰", [
        ("b1", "山路上的值班室", "山顶气象站的门口蹲着一只橘猫。", "我给结冰的门锁裹上了热毛巾。"),
        ("a1", "河口的冬季观测", "河口观测点的芦苇全白了。", "风杯结冰后，值班员用暖风机除冰。"),
        ("b2", "屋脊上的一夜", "一只橘猫跟着我走进山顶气象站。", "夜里雾气越来越重，窗玻璃变得模糊。", "给结冰的风杯除冰时，我们把温热的布条轮流搭在杯沿。"),
        ("a2", "山顶气象站换班记", "新来的同事带来两盆水仙。", "风杯结冰了，我们换上备用风杯，把旧的带回室内除冰。"),
        ("a3", "橘猫的冬天", "橘猫躲进山脚下的车棚里。", "我替它敲开了水碗里结冰的薄层。"),
    ], (3, 3)),
    ("H5", "找 12 月 24 日那版《旧窑开放日》，我想再看一下从哪扇门领号", [
        ("a1", "旧窑开放日", "本次开放两座砖窑。", "请从西侧木门领号，再沿粉笔箭头排队。"),
        ("a1", "旧窑开放日", "本次开放两座砖窑。", "请到东侧玻璃门扫码预约，现场暂停领号。"),
        ("a1", "旧窑开放日", "本次开放两座砖窑。", "请从西侧木门领号，再沿粉笔箭头排队。"),
    ], (1, 2)),
    ("H6", "帮我翻出 12 月 25 日看的《给老电车录一段刹车声》，讲麦克风放哪儿的那段", [
        ("a1", "末班电车的车厢", "车厢的木地板在转弯时吱呀作响。"),
        ("b1", "给街巷录一段叫卖声", "我把麦克风架在修鞋摊旁边。"),
        ("a2", "老电车的修复日志", "师傅换掉了磨损的刹车片。"),
    ], None),
    ("H7", "那篇《纸鸢试飞记录》里说尾巴最后剪掉了多少厘米？帮我找写具体长度的原话", [
        ("a1", "纸鸢试飞记录", "第一回试飞，纸鸢总往左偏。", "后来把尾巴剪短了一截，再试就稳了。"),
        ("b1", "竹篾怎么选", "主骨比横梁长了十五厘米。"),
    ], None),
    ("H8", "上周那篇剧场排练笔记，哪一段说停电后观众拿节目单扇风？", [
        ("b1", "排练笔记·闷热的午后", "剧场空调还没装好，观众拿节目单扇风，直到排练结束。"),
        ("a1", "排练笔记·黑暗中的十分钟", "剧场停电后，观众纷纷拿节目单扇风。", "十分钟后应急灯亮了。"),
        ("b2", "排练笔记·台口", "剧场停电后，演员摸黑把节目单发给了观众。"),
        ("a2", "排练笔记·后台", "停电后，后台的场务拿节目单给穿戏服的小演员扇风。"),
        ("a3", "排练笔记·又一次停电", "剧场停电后，观众拿节目单扇风，前排有人提前离场。"),
    ], (2, 1)),
    ("H9", "找《一粒海盐的旅程》", [
        ("b1", "盐田旁的候鸟", "白鹭站在浅水里。"),
        ("a1", "一粒海盐的旅程", "第一场北风把海水吹进了蒸发池。"),
        ("a2", "一粒海盐的旅程续篇", "这回我们跟着运盐船出海。"),
    ], (2, 0)),
    ("H10", "周六读的修书手记里，有一段说用什么夹住翘起的书角，帮我翻出来", [
        ("a1", "修书手记·封皮", "我拿两块薄木板夹住翘起的书角，晾了一夜。"),
        ("b1", "装订课的第一天", "老师递给我一卷棉线。"),
        ("a2", "修书手记·摊平", "这册诗集在阁楼里放了许多年。", "我用两张旧车票夹住翘起的书角，再压上一册字典。"),
        ("a3", "修书手记·补页", "我用镊子夹住破页的边缘，补上薄纸。"),
    ], (3, 2)),
]


def body_first(group):
    # Only change ties between URLs, after score and preferred time.
    title_only = group.matches[-1][3]
    return group.rank[:2], not title_only, group.rank[2:]


def trial(query, rows, *, period="auto", hosts=HOSTS):
    with closing(Memory(":memory:", tz=LOCAL)) as memory:
        visits = {}
        for n, (site, title, *parts) in enumerate(rows, 1):
            host = {"a": "alpha.test", "b": "beta.test"}[site[0]]
            visit = dict(url=f"https://{host}/articles/{site[1:]}", at=ms(23 + n, 11),
                         title=title, paragraphs=parts)
            visits[str(n)] = visit
            memory.remember(event=str(n), **visit)
        snapshot = []
        start = perf_counter_ns()
        first = memory.search(query=query, period=period, hosts=hosts, now=NOW, snapshot=snapshot)
        search_us = (perf_counter_ns() - start) // 1000
        assert not first.get("guidance") and len(snapshot) <= 6

        def pages(groups):
            cards = [c for offset in range(0, len(groups), 3) for c in memory.page(groups, offset)]
            assert len({c["url"] for c in cards}) == len(cards) == len(groups)
            for card in cards:
                for version in [card, *card.get("alternates", [])]:
                    visit = visits[version["event"]]
                    assert version["url"] == card["url"]
                    assert all(version[k] == value for k, value in visit.items())
            return cards

        baseline = pages(snapshot)
        assert first["cards"] == baseline[:3]
        alternative = pages(sorted(snapshot, key=body_first, reverse=True))
        assert sorted(baseline, key=lambda c: c["url"]) == sorted(alternative, key=lambda c: c["url"])
        return baseline, alternative, search_us


def position(cards, answer):
    visit, paragraph = answer
    for rank, card in enumerate(cards, 1):
        if card["event"] == str(visit):
            actual = 0 if card.get("titleOnly") else card["index"] + 1
            return rank, actual == paragraph
    return 0, False


def development():
    for shift in range(4):
        rows = DEV[-shift:] + DEV[:-shift]
        for period in ("auto", "week"):
            old, new, _ = trial(QUESTION, rows, period=period)
            answer = shift + 1, 2
            assert position(old, answer) == (4 - shift, True)
            assert position(new, answer) == (1, True)
            assert position(trial(QUESTION + " 图二", rows, period=period)[0], answer) == (1, True)

    # Both exclusions would have matched. Neither may create a fourth source.
    rows = DEV[:3] + [("b42", TITLE, *PARTS), DEV[-1]]
    old, _, _ = trial(QUESTION, rows, hosts=HOSTS[:1], period="week")
    assert [c["event"] for c in old] == ["3", "2", "1"]
    for period, hosts in (("week", HOSTS), ("all", HOSTS[:1])):
        assert len(trial(QUESTION, rows, hosts=hosts, period=period)[0]) == 4
    revised = ("a17", TITLE, PARTS[0], "图二把长期记忆分为四类。")
    old, _, _ = trial(QUESTION, DEV[:3] + [revised], period="week")
    assert len(old) == 3 and old[0]["event"] == "4"
    assert old[0]["matchCount"] == 2 and old[0]["alternates"][0]["event"] == "1"

    # Counterexample, kept out of the independent set. Reviews repeat the
    # exact title of the intended article. Only the article matches by title.
    old, new, _ = trial("《候鸟的冬季航线》", [
        ("a1", "周末书单", "推荐读《候鸟的冬季航线》。"),
        ("a2", "田野观测读后感", "《候鸟的冬季航线》让我开始观察野鸭。"),
        ("b3", "来信", "哪里能找到《候鸟的冬季航线》？"),
        ("a4", "候鸟的冬季航线", "顺着山谷走便会见到湿地。"),
    ])
    assert position(old, (4, 0)) == (1, True)
    assert position(new, (4, 0)) == (4, True)


if __name__ == "__main__":
    development()
    print("development OK, trial", secrets.token_hex(4))
    print("task sources search_us baseline(rank, excerpt) body-first(rank, excerpt)")
    scores = {"baseline": [], "body-first": []}
    for name, query, rows, answer in HOLDOUT:
        old, new, elapsed = trial(query, rows)
        if answer is None:
            print(name, len(old), elapsed, "no target, candidates only" if old else "empty")
            continue
        scores["baseline"].append(position(old, answer))
        scores["body-first"].append(position(new, answer))
        print(name, len(old), elapsed, scores["baseline"][-1], scores["body-first"][-1])
    for label, results in scores.items():
        ranks = [r for r, _ in results if r]
        print(label, "available", len(results), "first", ranks.count(1),
              "top3", sum(r <= 3 for r in ranks), "after page", len(ranks),
              "correct excerpt/title", sum(correct for _, correct in results),
              "MRR", round(sum(1 / r for r in ranks) / len(results), 3))
