# Changelog

Todas as alterações relevantes da extensão **Aiyori** são documentadas neste arquivo.

O formato segue [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e o projeto adota [Semantic Versioning](https://semver.org/lang/pt-BR/).

## [2.0.0] - 2026-12-20

### Novidades
- **Catálogo Crunchyroll no `#/remote`:** operações `continue_watching`, `watchlist`, `search`, `series_seasons`, `season_episodes` e comando `open_episode` (allowlist estrita de `/watch/`, sem trafegar tokens ou cookies pelo WebSocket).
- **Transmissão WebRTC `1080p`:** presets `1080p | 720p | 480p`, áudio limpo sem filtros de voz (`echoCancellation`, `noiseSuppression` e `autoGainControl` desativados, `128 kbps`), controle de bitrate (`maintain-resolution`) e preenchimento automático da aba (`tabfill`) no player Bitmovin.
- **Controle remoto da extensão:** emissão sanitizada de `ext_state` (provedores configurados sem expor chaves de API, trilhas, cache hit, keepalive e erros explícitos), troca de provedor/trilha, retradução e limpeza de cache pelo celular.
- **Keepalive MV3 via `chrome.alarms`:** mantém o Service Worker ativo apenas enquanto o controle remoto estiver habilitado.
- **Qualidade de tradução LLM:** contexto deslizante e mini-glossário entre lotes (`llm-context.js`) e fallback automático em `429`, `503` ou timeout para o próximo provedor LLM configurado.
- **Paridade do Modo Estudo no PC:** língua de estudo maior e apoio menor, **Modo Spoiler** (`Alt+S`) revelando estritamente na pausa com `0px` de layout shift e botão 💡 **Explicar frase inteira**.
- **Sincronização SRS bidirecional:** `srs-sync.js` integrado a `POST /api/srs/sync` do Aiyori Hub com deduplicação por `(word, lang)`, resolução por `updatedAt` e exclusões com tombstone (`deletedAt`).

### Correções
- Captura de trilhas `captions` (`caption.vtt`) em episódios dublados.
- Lock de escrita em `chrome.storage.session` para evitar perda de trilhas simultâneas.
- Rollback seguro em reload limpo sem ocultar legendas nativas antes de haver tradução pronta.
- Persistência de `volume`, `muted` e `playbackRate` em `sessionStorage` após `next_episode`.
- Classificação explícita do erro `no_key` quando nenhuma chave de tradução está configurada.

### Notas de Atualização
- Pareada com o **Aiyori Hub `v2.0.0`**.
- Adicionada a permissão `"alarms"` em `manifest.json` para keepalive do Service Worker MV3; ao atualizar, o navegador pode solicitar recarregar/reconfirmar a extensão.

## [1.0.0]

- Lançamento inicial Manifest V3 com tradução de legendas em tempo real, provedores LLM gratuitos + fallback offline, Modo Estudo com SRS e interface em 10 idiomas.
