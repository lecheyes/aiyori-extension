# Aiyori Extension (`v2.3.1`)

[English](README.md) · **Português (Brasil)** · [Aiyori Hub](https://github.com/lecheyes/Aiyori-Hub)

Extensão **Manifest V3** para **Brave**, **Chrome** e **Edge** com legendas bilíngues para animes, tradução por IA (Gemini, Groq, OpenRouter, xAI e fallback offline), **Modo Estudo** no PC com cartões **SRS** e integração completa de **Controle Remoto / Streaming WebRTC** com o **Aiyori Hub `v4.0.0`**.

> **Compatibilidade:** esta versão é pareada com o **Aiyori Hub `v4.0.0`** (`http://127.0.0.1:18770`).

## Principais Recursos
- **Legendas bilíngues & tradução inteligente:** contexto deslizante e mini-glossário entre lotes (`llm-context.js`), fallback automático em `429`/timeout para o próximo provedor LLM configurado e classificação explícita de `no_key`.
- **Modo Estudo no PC:** língua de estudo em destaque (maior) e tradução de apoio (menor), **Modo Spoiler** (`Alt+S`) que revela apenas ao pausar com `0px` de layout shift, explicação de frase inteira por IA e flashcards SRS.
- **Integração com Aiyori Hub `v4.0.0` (`#/remote`):**
  - Catálogo Crunchyroll no celular (*Explore / Browse* com `popular`, `new`, `simulcast` e filtro por gênero, *Continuar Assistindo*, *Minha Lista*, *Busca*, *Temporadas → Episódios* e `open_episode`);
  - Troca de idioma de áudio (`episode_versions` / `switch_audio_version` preservando tempo, volume e velocidade), legenda fonte (`select_track`) e idioma de tradução IA (`set_target_lang`), além de **Skip Intro `+1:30`** com *clamp* seguro no fim do episódio;
  - Ponte de controle remoto para a API do player **Bitmovin** no mundo `MAIN` (com fallback automático para `<video>` HTML5), evitando travamentos de MSE em seeks fora do buffer e prevenindo ping-pong no WebSocket `/ws/remote`;
  - Transmissão WebRTC até **`1080p`** com áudio limpo sem filtros de voz e preenchimento automático da aba (`tabfill`);
  - Drawer de controle remoto da extensão (`ext_state` sanitizado, troca de provedor/trilha, retradução e limpeza de cache);
  - Keepalive MV3 via `chrome.alarms` ativo apenas enquanto o controle remoto estiver habilitado;
  - **Sincronização SRS bidirecional** (`POST /api/srs/sync`) com deduplicação e exclusões via tombstone.
- **Privacidade & Segurança:** zero telemetria, zero `innerHTML`, zero tráfego de chaves de API, cookies ou tokens pelo WebSocket `/ws/remote`, allowlist estrita de `/watch/` e paridade exata nos **10 idiomas** (`de`, `en`, `es`, `fr`, `it`, `ja`, `ko`, `pt-BR`, `ru`, `zh-CN`).

## Instalação (Carregar sem compactação)
1. Baixe `aiyori-extension-v2.3.1.zip` na página de [Releases](https://github.com/lecheyes/aiyori-extension/releases/latest) e extraia o conteúdo em uma pasta permanente (ou use diretamente a pasta `extension/` deste repositório).
2. Abra `brave://extensions` (ou `chrome://extensions` / `edge://extensions`).
3. Ative **Modo do desenvolvedor**.
4. Clique em **Carregar sem compactação** e selecione a pasta que contém `manifest.json`.
5. Ao atualizar a partir da `v1.0.0`, o navegador pode pedir para recarregar/reconfirmar a extensão devido à permissão `alarms`.

## Atalhos Principais
| Atalho | Ação |
|---|---|
| `Alt+S` | Alternar Modo Spoiler (revela a tradução apenas ao pausar) |
| `Alt+N` | Ocultar/exibir legendas nativas do player |

## Testes Automatizados (Node.js)
```powershell
node tests/test_srs_sync.mjs
node tests/test_cr_catalog.mjs
node tests/test_remote_bridge.mjs
node tests/test_remote_stream.mjs
node tests/test_ai_fallback.mjs
node tests/test_srs.mjs
node tests/test_study.mjs
node tests/test_capture.mjs
node tests/test_quickwins.mjs
node tests/test_remote_session.mjs
```

Consulte também [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), [CHANGELOG.md](CHANGELOG.md) e [LICENSE](LICENSE).
