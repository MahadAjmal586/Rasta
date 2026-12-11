import httpx
import respx

from app.ingest.extractor import ExtractedIncident, Extractor, rule_extract
from app.ingest.sources import RawItem, RssNewsSource, is_relevant
from app.repositories import incidents as repo


def test_rule_extract_roman_urdu_closure(geocoder):
    item = RawItem(
        text="Faizabad se Murree Road container laga diye gaye, traffic band hai", source="whatsapp"
    )
    ext = rule_extract(item, geocoder)
    assert ext and ext.kind == "closure" and ext.severity == "high"
    assert ext.area_name in ("Faizabad", "Murree Road")


def test_rule_extract_non_incident(geocoder):
    assert rule_extract(RawItem(text="Cricket match today, great weather", source="rss"), geocoder) is None


def test_relevance_filter():
    assert is_relevant("Srinagar Highway closed due to protest in Islamabad")
    assert not is_relevant("Karachi traffic jam on Shahrah-e-Faisal")


def test_raw_item_key_stable():
    a = RawItem(text="x", source="rss", url="https://a/1")
    assert a.key == RawItem(text="different", source="rss", url="https://a/1").key


class BrokenLLM:
    async def generate_json(self, prompt, schema, system=None):
        raise RuntimeError("quota")


class FakeLLM:
    async def generate_json(self, prompt, schema, system=None):
        return ExtractedIncident(
            is_incident=True,
            kind="accident",
            severity="medium",
            area_name="Zero Point",
            road_names=[],
            title="Accident at Zero Point",
            summary="Two cars collided.",
        )


async def test_llm_failure_falls_back_to_rules(geocoder):
    ext = await Extractor(geocoder, BrokenLLM()).extract(
        RawItem(text="Accident at Zero Point Islamabad", source="rss")
    )
    assert ext and ext.kind == "accident"


async def test_llm_extraction_used(geocoder):
    ext = await Extractor(geocoder, FakeLLM()).extract(RawItem(text="haadsa", source="rss"))
    assert ext.area_name == "Zero Point"


async def test_pipeline_dedupes_and_is_idempotent(pipeline, session_factory, notifier):
    items = [
        RawItem(
            text="Faizabad interchange blocked with containers, Islamabad", source="rss", url="https://n/1"
        ),
        RawItem(text="Faizabad pe containers, road band hai", source="whatsapp"),
    ]
    new, merged = await pipeline.process_items(items)
    assert len(new) == 1 and merged == 1
    again, merged2 = await pipeline.process_items(items)  # same items again -> skipped
    assert again == [] and merged2 == 0
    with session_factory() as s:
        rows = repo.list_active(s, include_unconfirmed=True)
    assert len(rows) == 1 and rows[0].reports == 2 and rows[0].confirmed
    assert len(notifier.published) == 2


async def test_pipeline_skips_unlocatable(pipeline):
    new, _ = await pipeline.process_items([RawItem(text="Road blocked somewhere in Lahore", source="rss")])
    assert new == []


@respx.mock
async def test_rss_source_filters_relevant_items():
    feed = """<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>
      <item><title>Faizabad closed for traffic in Islamabad</title><link>https://n/a</link></item>
      <item><title>Cricket news</title><link>https://n/b</link></item></channel></rss>"""
    respx.get("https://feed.test/rss").mock(return_value=httpx.Response(200, text=feed))
    items = await RssNewsSource(["https://feed.test/rss"]).fetch()
    assert [i.url for i in items] == ["https://n/a"]


@respx.mock
async def test_rss_source_survives_http_error():
    respx.get("https://feed.test/rss").mock(return_value=httpx.Response(500))
    assert await RssNewsSource(["https://feed.test/rss"]).fetch() == []
