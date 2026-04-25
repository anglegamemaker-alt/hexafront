# SHAPE FRONT - Geometric Warfare
## Hex-Grid Real-Time Strategy IO Game v3.0

### 실행 방법

```bash
cd shapefront
npm install
npm start
```

브라우저에서 `http://localhost:3000` 접속

### 게임 방법

1. **QUICK PLAY** - AI 상대 즉시 대전
2. **RANKED MATCH** - 다른 플레이어와 MMR 기반 매칭

### 조작법

- **유닛 배치**: 좌측 유닛바에서 드래그 앤 드롭
- **웨이포인트**: 하단 WAYPOINT 버튼 → 클릭으로 경로 생성 → 우클릭으로 완료
- **경로 삭제**: DELETE PATH 버튼 → 경로 클릭
- **건설 유닛**: OUTPOST/WALL/TOWER 버튼 → 영역 내 클릭 배치
- **카메라 이동**: 가운데 마우스 버튼 또는 Shift+드래그
- **줌**: 마우스 휠

### 프로젝트 구조

```
shapefront/
├── package.json
├── client/
│   └── index.html          — 게임 클라이언트 (Canvas 2D 렌더링)
└── server/
    └── src/
        ├── index.js         — Express + WebSocket 서버 진입점
        ├── game/
        │   ├── GameEngine.js  — 서버 권위적 게임 시뮬레이션
        │   ├── GameRoom.js    — 게임 방 관리
        │   ├── HexGrid.js     — 헥스 그리드 유틸리티
        │   └── Units.js       — 전체 유닛 정의 및 스탯
        └── matchmaking/
            └── MatchQueue.js  — MMR 기반 매칭 큐

```

### 구현된 시스템

- ✅ 헥스 그리드 맵 (Axial 좌표계)
- ✅ 전체 유닛 시스템 (원, 삼각형, 사각형, 육각형, 건설)
- ✅ 근접 전투 시스템 (선제타격→반격→재교전)
- ✅ 원거리 전투 시스템 (레이캐스트/투사체)
- ✅ 삼각형 대시 능력 (무적, 충돌 데미지, 충격파)
- ✅ 분대 시스템 (Horde 이동)
- ✅ 웨이포인트 시스템 (생성/삭제/순환경로)
- ✅ 건설 유닛 시스템 (전초기지/벽/타워)
- ✅ 재화 시스템 (기본수입 + 킬보상)
- ✅ 영토 시스템
- ✅ 공격 우선순위 시스템
- ✅ 서버 권위적 모델 (20Hz 틱)
- ✅ WebSocket 실시간 통신
- ✅ MMR 기반 매칭 시스템 (Elo)
- ✅ 투사체 피격 분기 (일반/육각형/건설)
- ✅ VFX 파티클 시스템 + Screen Shake
- ✅ AI 대전 (Quick Play)
- ✅ 게스트 계정 시스템

### 기술 스택

- **서버**: Node.js, Express, WebSocket (ws)
- **클라이언트**: HTML5 Canvas 2D, Vanilla JS
- **통신**: WebSocket (JSON 프로토콜)
- **매칭**: In-memory MMR Sorted Queue (Redis 대체)
