import pytest
from quantdesk import db, settings
from quantdesk.config import load_config
from quantdesk.agent import llm


def test_primary_only_blocks_helpers_and_server_fallback(env,monkeypatch):
    monkeypatch.setenv("QD_LLM_PRIMARY_ONLY","1")
    monkeypatch.setenv("GEMINI_API_KEY","fixture")
    monkeypatch.setenv("QD_LLM_FALLBACKS","1")
    cfg=load_config(reload=True)
    assert not cfg.llm_fallbacks and not llm.free_helpers()
    primary = llm.LLM(client=object())
    router=llm.Router(primary,[object()])
    assert router._chain("hypothesis")==[primary]
    assert router.second_opinion("check","","",{}) is None
    with pytest.raises(llm.LLMError):
        llm.LLM(route={"name":"helper","model":"test"})


def test_railway_locks_python_out(env,monkeypatch):
    monkeypatch.setenv("RAILWAY_ENVIRONMENT_ID","test")
    monkeypatch.setenv("QD_SANDBOX_MODE","local")
    cfg=load_config(reload=True)
    assert cfg.sandbox_mode=="disabled" and cfg.llm_primary_only


def test_inflight_reservation_prevents_second_paid_request(env,monkeypatch):
    monkeypatch.setenv("QD_LLM_PROVIDER","openai")
    monkeypatch.setenv("QD_LLM_MODEL","test-paid")
    monkeypatch.setenv("QD_LLM_PRICE_OUT","10")
    load_config(reload=True)
    settings.operator_update("budget",{"daily_usd":.015})
    client=llm.LLM(http_post=object())
    request=dict(system="s",user="u",max_tokens=1000)
    cid=client._record_start("one",request)
    with pytest.raises(llm.BudgetExceeded):
        client._record_start("two",request)
    client._record_end(cid,"ok",None,None,dict(input_tokens=1,output_tokens=2),"ok")
    assert client._record_start("two",request)>cid
