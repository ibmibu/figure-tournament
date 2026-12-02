'use client';
import { useEffect, useRef, useState } from 'react';
import { getSupabaseBrowserClient } from '../../../lib/supabase/client';

const STORAGE_KEY = 'figure-tournament-list-v1';
const LAST_SERIES_TAG_KEY = 'figure-tournament-last-series-tag-v1';
const LAST_TOURNAMENT_NAME_KEY = 'figure-tournament-last-name-v1';
const LAST_STREAM_URL_KEY = 'figure-tournament-last-stream-url-v1';
const LAST_STREAM_FRIEND_CODE_KEY = 'figure-tournament-last-stream-friend-code-v1';
const LAST_DESCRIPTION_KEY = 'figure-tournament-last-description-v1';
const STAGES = ['終点', '戦場', '小戦場', 'ポケモンスタジアム2', 'すま村', 'カロスポケモンリーグ', '村と街', 'ホロウバスティオン'];
const DEFAULT_STARTERS = ['終点', '戦場', '小戦場', '村と街', 'ホロウバスティオン'];
const DEFAULT_COUNTERPICKS = ['ポケモンスタジアム2', 'すま村', 'カロスポケモンリーグ'];

function nextTournamentName(previousName) {
  const match = previousName.match(/^(.*?)(\d+)([^\d]*)$/u);
  if (!match) return previousName;
  const nextNumber = String(Number(match[2]) + 1).padStart(match[2].length, '0');
  return `${match[1]}${nextNumber}${match[3]}`;
}

export default function NewTournamentPage() {
  const [editId, setEditId] = useState('');
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [loadingEdit, setLoadingEdit] = useState(false);
  const [checkingAuth, setCheckingAuth] = useState(true);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const { data, error } = await getSupabaseBrowserClient().auth.getSession();
        if (error) throw error;
        if (!data.session) {
          window.location.replace(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
          return;
        }
        if (active) setCheckingAuth(false);
      } catch (error) {
        if (active) setError(error.message || 'ログイン状態を確認できませんでした。');
      }
    })();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (checkingAuth || new URLSearchParams(window.location.search).has('edit')) return;
    try { const savedTag = window.localStorage.getItem(LAST_SERIES_TAG_KEY); if (savedTag !== null) setSeriesTag(savedTag); const savedName = window.localStorage.getItem(LAST_TOURNAMENT_NAME_KEY); if (savedName) setName(current => current || nextTournamentName(savedName)); const savedStreamUrl = window.localStorage.getItem(LAST_STREAM_URL_KEY); if (savedStreamUrl !== null) setStreamUrl(savedStreamUrl); const savedFriendCode = window.localStorage.getItem(LAST_STREAM_FRIEND_CODE_KEY); if (savedFriendCode !== null) setStreamFriendCode(savedFriendCode); const savedDescription = window.localStorage.getItem(LAST_DESCRIPTION_KEY); if (savedDescription !== null) setDescription(savedDescription); } catch {}
    let active = true;
    (async () => {
      try {
        const { data } = await getSupabaseBrowserClient().auth.getSession();
        if (!data.session) return;
        const response = await fetch('/api/tournaments/presets', {
          headers: { Authorization: `Bearer ${data.session.access_token}` },
          cache: 'no-store',
        });
        if (!response.ok) return;
        const result = await response.json();
        const previous = result.previous;
        if (active && previous) {
          setName(current => current || nextTournamentName(previous.name));
          setSeriesTag(current => current || (previous.seriesTags?.[0] || ''));
          setStreamUrl(current => current || previous.streamUrl || '');
          setStreamFriendCode(current => current || previous.streamFriendCode || '');
        }
        if (active) setKnownSeriesTags(Array.isArray(result.knownSeriesTags) ? result.knownSeriesTags : []);
      } catch { /* Keep the name empty if previous tournaments cannot be loaded. */ }
    })();
    return () => { active = false; };
  }, [checkingAuth]);

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('edit') || '';
    if (id) {
      setEditId(id);
      setLoadingEdit(true);
    }
  }, []);
  const [name, setName] = useState('');
  const [seriesTag, setSeriesTag] = useState('');
  const [knownSeriesTags, setKnownSeriesTags] = useState([]);
  const [format, setFormat] = useState(3);
  const [tournamentType, setTournamentType] = useState('single');
  const [participants, setParticipants] = useState(16);
  const [date, setDate] = useState('');

  useEffect(() => {
    const nextWeek = new Date();
    nextWeek.setDate(nextWeek.getDate() + 7);
    const localDate = `${nextWeek.getFullYear()}-${String(nextWeek.getMonth() + 1).padStart(2, '0')}-${String(nextWeek.getDate()).padStart(2, '0')}`;
    if (!new URLSearchParams(window.location.search).has('edit')) setDate(localDate);
  }, []);
  const [hour, setHour] = useState('21');
  const [selectedStages, setSelectedStages] = useState([...STAGES]);
  const [customStageName, setCustomStageName] = useState('');
  const [stageRejects, setStageRejects] = useState(false);
  const [teamTournament, setTeamTournament] = useState(false);
  const [teamAttack, setTeamAttack] = useState(false);
  const [autoSeed, setAutoSeed] = useState(false);
  const [characterDeclaration, setCharacterDeclaration] = useState(false);
  const [characterDeclarationCount, setCharacterDeclarationCount] = useState(1);
  const [characterRestriction, setCharacterRestriction] = useState(false);
  const [editingStarted, setEditingStarted] = useState(false);
  const [starterStages, setStarterStages] = useState([...DEFAULT_STARTERS]);
  const [counterpickStages, setCounterpickStages] = useState([...DEFAULT_COUNTERPICKS]);
  const [firstPlayerRejects, setFirstPlayerRejects] = useState(1);
  const [secondPlayerRejects, setSecondPlayerRejects] = useState(2);
  const [laterRejects, setLaterRejects] = useState(3);
  const [description, setDescription] = useState('');
  const [streamUrl, setStreamUrl] = useState('');
  const [streamFriendCode, setStreamFriendCode] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!editId || checkingAuth) return;
    let active = true;
    (async () => {
      try {
        const { data } = await getSupabaseBrowserClient().auth.getSession();
        const session = data.session;
        if (!session) { window.location.href = `/login?next=${encodeURIComponent('/tournaments/new?edit=' + editId)}`; return; }
        const response = await fetch(`/api/tournaments?id=${encodeURIComponent(editId)}&fresh=1`, { headers: { Authorization: `Bearer ${session.access_token}` }, cache: 'no-store' });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || '大会情報を読み込めませんでした。');
        const t = result.tournament;
        if (!t.canEditSettings && !t.isOwner) throw new Error('この大会を編集する権限がありません。');
        if (!active) return;
        setName(t.name || '');
        setStreamUrl(t.streamUrl || '');
        setStreamFriendCode(t.streamFriendCode || '');
        setSeriesTag(Array.isArray(t.seriesTags) ? (t.seriesTags[0] || '') : '');
        setFormat(Number(t.bestOf) === 5 ? 5 : 3);
        setTournamentType(t.tournamentType === 'double' ? 'double' : 'single');
        setParticipants(Number(t.participants) || 8);
        setDate(t.date ? t.date.slice(0, 10) : '');
        setHour(t.date ? t.date.slice(11, 13) : '21');
        setSelectedStages(Array.isArray(t.stages) ? t.stages : [...STAGES]);
        setStageRejects(Boolean(t.stageRejects));
        setTeamTournament(t.teamTournament === true);
        setTeamAttack(t.teamAttack === true);
        setAutoSeed(Boolean(t.autoSeed));
        setCharacterDeclaration(Boolean(t.characterDeclaration));
        setCharacterDeclarationCount(Number.isInteger(t.characterDeclarationCount) && t.characterDeclarationCount >= 1 && t.characterDeclarationCount <= 10 ? t.characterDeclarationCount : 1);
        setCharacterRestriction(Boolean(t.characterRestriction));
        setEditingStarted(Boolean(t.bracket && !t.bracket.complete));
        setStarterStages(t.stageSettings?.starterStages || [...DEFAULT_STARTERS]);
        setCounterpickStages(t.stageSettings?.counterpickStages || [...DEFAULT_COUNTERPICKS]);
        setFirstPlayerRejects(Number(t.stageSettings?.firstPlayerRejects) || 1);
        setSecondPlayerRejects(Number(t.stageSettings?.secondPlayerRejects) || 2);
        setLaterRejects(Number(t.stageSettings?.laterRejects) || 3);
        setDescription(t.description || '');
      } catch (e) { if (active) setError(e.message || '読み込みに失敗しました。'); }
      finally { if (active) setLoadingEdit(false); }
    })();
    return () => { active = false; };
  }, [editId, checkingAuth]);

  const stageOptions = [...new Set([...STAGES, ...selectedStages])];
  function addCustomStage() {
    const name = customStageName.trim();
    if (!name) return;
    if (name.length > 40) { setError('追加ステージ名は40文字以内にしてください。'); return; }
    setSelectedStages(old => old.includes(name) ? old : [...old, name]);
    setCustomStageName('');
    setError('');
  }

  function toggleStage(stage, setter) {
    setter(old => old.includes(stage) ? old.filter(item => item !== stage) : [...old, stage]);
  }

  async function createTournament(event) {
    event.preventDefault();
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('大会名を入力してください。');
      return;
    }
    if (selectedStages.length === 0) {
      setError('使用ステージを1つ以上選択してください。');
      return;
    }
    const effectiveStarters = starterStages.filter(stage => selectedStages.includes(stage));
    const effectiveCounterpicks = counterpickStages.filter(stage => selectedStages.includes(stage));
    if (stageRejects && (effectiveStarters.length === 0 || effectiveCounterpicks.length === 0)) {
      setError('拒否ステージありの場合、使用ステージの中からスターターとカウンターピックをそれぞれ1つ以上選択してください。');
      return;
    }

    let session;
    try {
      const { data, error: sessionError } = await getSupabaseBrowserClient().auth.getSession();
      if (sessionError) throw sessionError;
      session = data.session;
    } catch (authError) {
      setError(authError.message || 'ログイン状態を確認できませんでした。');
      return;
    }
    if (!session) {
      window.location.href = `/login?next=${encodeURIComponent('/tournaments/new')}`;
      return;
    }

    if (streamUrl.trim()) {
      try { const url = new URL(streamUrl.trim()); if (!['https:', 'http:'].includes(url.protocol)) throw new Error(); }
      catch { setError('配信先URLはhttps://から始まる正しいURLを入力してください。'); return; }
    }
    if (streamFriendCode.trim() && !/^[A-Z0-9-]+$/.test(streamFriendCode.trim().toUpperCase())) {
      setError('配信台のフレンドコードは英数字とハイフンのみで入力してください。'); return;
    }

    const tournament = {
      id: editId || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      description: description.trim(),
      streamUrl: streamUrl.trim(),
      streamFriendCode: streamFriendCode.trim().toUpperCase(),
      name: trimmedName,
      seriesTags: seriesTag.trim() ? [seriesTag.trim()] : [],
      format: `BO${format}`,
      bestOf: format,
      tournamentType,
      participants: Number(participants),
      date: date ? `${date}T${hour}:00` : '',
      stages: selectedStages,
      stageRejects,
      teamTournament,
      teamAttack: teamTournament && teamAttack,
      autoSeed,
      characterDeclaration,
      characterDeclarationCount,
      characterRestriction,
      stageSettings: stageRejects ? {
        starterStages: effectiveStarters,
        counterpickStages: effectiveCounterpicks,
        firstPlayerRejects: Number(firstPlayerRejects),
        secondPlayerRejects: Number(secondPlayerRejects),
        laterRejects: Number(laterRejects),
      } : null,
      status: editId ? '募集中' : '募集中',
      createdAt: new Date().toISOString(),
    };

    try {
      const response = await fetch('/api/tournaments', {
        method: editId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({
          tournament: editingStarted ? Object.fromEntries(
            Object.entries(tournament).filter(([key]) => ![
              'format', 'bestOf', 'tournamentType', 'participants', 'stages', 'stageRejects', 'teamTournament', 'teamAttack',
              'autoSeed', 'characterDeclaration', 'characterDeclarationCount', 'stageSettings',
            ].includes(key))
          ) : tournament,
          editSettings: Boolean(editId),
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '保存できませんでした。');
      try { window.localStorage.setItem(LAST_SERIES_TAG_KEY, seriesTag.trim()); window.localStorage.setItem(LAST_STREAM_URL_KEY, streamUrl.trim()); window.localStorage.setItem(LAST_STREAM_FRIEND_CODE_KEY, streamFriendCode.trim().toUpperCase()); window.localStorage.setItem(LAST_DESCRIPTION_KEY, description.trim()); if (!editId) { window.localStorage.setItem(LAST_TOURNAMENT_NAME_KEY, trimmedName); window.localStorage.setItem(LAST_STREAM_URL_KEY, streamUrl.trim()); window.localStorage.setItem(LAST_STREAM_FRIEND_CODE_KEY, streamFriendCode.trim().toUpperCase()); } } catch {}
      window.location.href = `/tournaments/${encodeURIComponent(editId || result.id || tournament.id)}`;
    } catch (saveError) {
      setError(saveError.message || '保存できませんでした。通信状況とサーバー設定を確認してください。');
    }
    } finally { savingRef.current = false; setSaving(false); }
  }

  const weekday = date ? ['日', '月', '火', '水', '木', '金', '土'][new Date(date + 'T12:00:00').getDay()] : '';

  if (checkingAuth && !error) return <main className="page"><p className="setting-help">ログイン状態を確認しています…</p></main>;

  return <main className="page tournament-create-page">
    
    <section className="intro">
      
      <a className="back-link" href="/">← 大会一覧に戻る</a>
      <h1>{editId ? '大会を編集' : '大会を作成'}</h1>
      <p>大会ルールとステージを設定してください。</p>
    </section>

    <section className="create-panel">
      {loadingEdit ? <p className="setting-help">大会情報を読み込み中…</p> : <form onSubmit={createTournament}>
        {editingStarted && <p className="setting-help">大会進行中のため、対戦形式・参加人数・ステージなど試合のルールは変更できません。大会名・タグ・日時・配信情報・説明・キャラ制限は編集できます。</p>}
        <label>大会名 <span className="required">必須</span>
          <input value={name} onChange={event => setName(event.target.value)} placeholder="大会名を入力" maxLength={80} autoFocus required />
        </label>

        <label>大会タグ
          <input value={seriesTag} onChange={event => setSeriesTag(event.target.value)} placeholder="例：人形劇" maxLength={40} list="tournament-series-tags" />
          <datalist id="tournament-series-tags">{knownSeriesTags.map(tag => <option key={tag} value={tag} />)}</datalist>
          <small className="setting-help">同じタグの大会を戦績ページでまとめて表示できます。</small>
        </label>

        <fieldset className="setup-group" disabled={editingStarted}>
          <legend>対戦形式</legend>
          <div className="format-options">
            <button type="button" className={format === 3 ? 'format-option selected' : 'format-option'} aria-pressed={format === 3} onClick={() => setFormat(3)}><strong>BO3</strong></button>
            <button type="button" className={format === 5 ? 'format-option selected' : 'format-option'} aria-pressed={format === 5} onClick={() => setFormat(5)}><strong>BO5</strong></button>
          </div>
        </fieldset>

        <fieldset className="setup-group" disabled={editingStarted}>
          <legend>トーナメント方式</legend>
          <div className="format-options tournament-type-options">
            <button type="button" className={tournamentType === 'single' ? 'format-option selected' : 'format-option'} aria-pressed={tournamentType === 'single'} onClick={() => setTournamentType('single')}><strong>シングルエリミ</strong></button>
            <button type="button" className={tournamentType === 'double' ? 'format-option selected' : 'format-option'} aria-pressed={tournamentType === 'double'} onClick={() => setTournamentType('double')}><strong>ダブルエリミ</strong></button>
          </div>
        </fieldset>

        <label>{teamTournament ? '参加チーム数' : '参加人数'}
          <select value={participants} disabled={editingStarted} onChange={event => setParticipants(Number(event.target.value))}>
            {[2, 4, 8, 16, 32, 64, 128].map(count => <option key={count} value={count}>{count}{teamTournament ? 'チーム' : '人'}</option>)}
          </select>
        </label>

        <fieldset className="setup-group">
          <legend>開始日時</legend>
          <label>日付
            <div className="date-with-weekday">
              <span className={date ? '' : 'date-placeholder'}>{date ? `${date.replaceAll('-', '/') }(${weekday})` : '日付を選択'}</span>
              <input aria-label="開始日" type="date" value={date} onChange={event => setDate(event.target.value)} onClick={event => { try { event.currentTarget.showPicker(); } catch {} }} />
            </div>
          </label>
          <label>時間
            <select value={hour} onChange={event => setHour(event.target.value)}>
              {Array.from({ length: 24 }, (_, index) => String(index).padStart(2, '0')).map(value => <option key={value} value={value}>{value}:00</option>)}
            </select>
          </label>
        </fieldset>

        <fieldset className="setup-group" disabled={editingStarted}>
          <legend>使用ステージ</legend>
          <div className="stage-checkbox-grid">
            {stageOptions.map(stage => <label className="stage-checkbox" key={stage}>
              <input type="checkbox" checked={selectedStages.includes(stage)} onChange={() => toggleStage(stage, setSelectedStages)} />
              <span>{stage}</span>
            </label>)}
          </div>
          <div className="custom-stage-entry"><label htmlFor="customStageName">追加ステージ（1行につき1つ）</label><div className="custom-stage-input"><input id="customStageName" type="text" maxLength={40} value={customStageName} onChange={e => setCustomStageName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addCustomStage(); } }} /><button type="button" onClick={addCustomStage} disabled={!customStageName.trim()}>追加</button></div></div>
        </fieldset>

        <fieldset className="setup-group" disabled={editingStarted}>
          <div className="create-switch-heading"><span className="create-switch-label"><span className="create-switch-title">拒否ステージ</span></span><label className="create-switch-control"><span className="create-switch-status">{stageRejects ? 'あり' : 'なし'}</span><input type="checkbox" checked={stageRejects} onChange={event => setStageRejects(event.target.checked)} aria-label="拒否ステージ" /><span className="create-switch-track" aria-hidden="true" /></label></div>
          {stageRejects && <div className="reject-settings">
            <p className="setting-help">使用ステージの中から、スターターとカウンターピックを選択してください。</p>
            <h3>スターターステージ</h3>
            <div className="stage-checkbox-grid">
              {stageOptions.filter(stage => selectedStages.includes(stage)).map(stage => <label className="stage-checkbox" key={stage}>
                <input type="checkbox" checked={starterStages.includes(stage)} onChange={() => toggleStage(stage, setStarterStages)} />
                <span>{stage}</span>
              </label>)}
            </div>
            <h3>カウンターピックステージ</h3>
            <div className="stage-checkbox-grid">
              {stageOptions.filter(stage => selectedStages.includes(stage)).map(stage => <label className="stage-checkbox" key={stage}>
                <input type="checkbox" checked={counterpickStages.includes(stage)} onChange={() => toggleStage(stage, setCounterpickStages)} />
                <span>{stage}</span>
              </label>)}
            </div>
            <div className="reject-count-grid">
              <label>最初のプレイヤーの拒否数
                <select value={firstPlayerRejects} onChange={event => setFirstPlayerRejects(Number(event.target.value))}>{[1,2,3,4].map(n => <option key={n} value={n}>{n}ステージ</option>)}</select>
              </label>
              <label>次のプレイヤーの拒否数
                <select value={secondPlayerRejects} onChange={event => setSecondPlayerRejects(Number(event.target.value))}>{[1,2,3,4].map(n => <option key={n} value={n}>{n}ステージ</option>)}</select>
              </label>
              <label>2ゲーム目以降の拒否数
                <select value={laterRejects} onChange={event => setLaterRejects(Number(event.target.value))}>{[1,2,3,4].map(n => <option key={n} value={n}>{n}ステージ</option>)}</select>
              </label>
            </div>
          </div>}
        </fieldset>

        <fieldset className="setup-group" disabled={editingStarted}>
          <div className="create-switch-heading"><span className="create-switch-label"><span className="create-switch-title">チーム大会</span><details className="create-help" name="tournament-create-help"><summary className="create-help-icon" aria-label="チーム大会の説明">?</summary><span className="create-help-popover">代表者が参加登録し、任意で相方を招待できます。ソロ参加も可能です。対戦操作は代表者のみ行い、チーム大会の結果は個人戦績にカウントしません。</span></details></span><label className="create-switch-control"><span className="create-switch-status">{teamTournament ? 'あり' : 'なし'}</span><input type="checkbox" checked={teamTournament} onChange={event => setTeamTournament(event.target.checked)} aria-label="チーム大会" /><span className="create-switch-track" aria-hidden="true" /></label></div>
          {teamTournament && <div className="reject-settings">
            <div className="create-switch-heading"><span className="create-switch-label"><span className="create-switch-title">チームアタック（TA）</span><details className="create-help" name="tournament-create-help"><summary className="create-help-icon" aria-label="チームアタックの説明">?</summary><span className="create-help-popover">味方への攻撃が当たるルールにするか選択します。</span></details></span><div className="format-options"><button type="button" className={!teamAttack ? 'format-option selected' : 'format-option'} aria-pressed={!teamAttack} onClick={() => setTeamAttack(false)}>TAなし</button><button type="button" className={teamAttack ? 'format-option selected' : 'format-option'} aria-pressed={teamAttack} onClick={() => setTeamAttack(true)}>TAあり</button></div></div>
          </div>}
        </fieldset>

        <fieldset className="setup-group" disabled={editingStarted}>
          <div className="create-switch-heading"><span className="create-switch-label"><span className="create-switch-title">自動シード</span><details className="create-help" name="tournament-create-help"><summary className="create-help-icon" aria-label="自動シードの説明">?</summary><span className="create-help-popover">参加者のレート上位25%（最低2名）を離して配置します。その他はランダムです。</span></details></span><label className="create-switch-control"><span className="create-switch-status">{autoSeed ? 'あり' : 'なし'}</span><input type="checkbox" checked={autoSeed} onChange={event => setAutoSeed(event.target.checked)} aria-label="自動シード" /><span className="create-switch-track" aria-hidden="true" /></label></div>
        </fieldset>

        <fieldset className="setup-group" disabled={editingStarted}>
          <div className="create-switch-heading"><span className="create-switch-label"><span className="create-switch-title">キャラ宣言</span><details className="create-help" name="tournament-create-help"><summary className="create-help-icon" aria-label="キャラ宣言の説明">?</summary><span className="create-help-popover">参加者が指定された数の異なる使用キャラクターとカラーを大会前に宣言します。送信後は変更できません。</span></details></span><label className="create-switch-control"><span className="create-switch-status">{characterDeclaration ? 'あり' : 'なし'}</span><input type="checkbox" checked={characterDeclaration} onChange={event => setCharacterDeclaration(event.target.checked)} aria-label="キャラ宣言" /><span className="create-switch-track" aria-hidden="true" /></label></div>
          {characterDeclaration && <div className="reject-settings">
            <label>宣言するキャラ数
              <select value={characterDeclarationCount} onChange={event => setCharacterDeclarationCount(Number(event.target.value))}>
                {Array.from({ length: 5 }, (_, i) => i + 1).map(count => <option value={count} key={count}>{count}キャラ</option>)}
                {editId && characterDeclarationCount > 5 && <option value={characterDeclarationCount}>{characterDeclarationCount}キャラ（既存設定）</option>}
              </select>
            </label>
            <small className="setting-help">各参加者が指定した数の異なるキャラクターを宣言します。</small>
          </div>}
        </fieldset>
        <fieldset className="setup-group">
          <div className="create-switch-heading"><span className="create-switch-label"><span className="create-switch-title">キャラ制限</span><details className="create-help" name="tournament-create-help"><summary className="create-help-icon" aria-label="キャラ制限の説明">?</summary><span className="create-help-popover">使用できるキャラを限定する大会では「あり」にしてください。優勝と使用キャラ回数は通常どおり集計し、単騎達成にはカウントしません。</span></details></span><label className="create-switch-control"><span className="create-switch-status">{characterRestriction ? 'あり' : 'なし'}</span><input type="checkbox" checked={characterRestriction} onChange={event => setCharacterRestriction(event.target.checked)} aria-label="キャラ制限" /><span className="create-switch-track" aria-hidden="true" /></label></div>
        </fieldset>

        <label>配信先URL
          <input type="url" value={streamUrl} onChange={event => setStreamUrl(event.target.value)} placeholder="https://www.youtube.com/live/..." />
        </label>
        <label>配信台のフレンドコード
          <input type="text" value={streamFriendCode} onChange={event => setStreamFriendCode(event.target.value.toUpperCase())} placeholder="SW-0000-0000-0000" pattern="[A-Za-z0-9-]+" title="英数字とハイフンのみ" />
        </label>
        <label>大会説明
          <textarea value={description} onChange={event => setDescription(event.target.value)} placeholder="大会について伝えたいことがあれば入力してください。" rows={4} maxLength={2000} />
        </label>

        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="form-actions">
          <a className="cancel-link" href="/">キャンセル</a>
          <button className="submit" type="submit" disabled={saving}>{saving ? '保存中…' : editId ? '変更を保存する' : '大会を作成する'}</button>
        </div>
      </form>}
    </section>
  </main>;
}
