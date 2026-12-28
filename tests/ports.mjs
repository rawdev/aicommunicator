// 시험이 포트 0 으로 켜는 서버가 fetch 가 열지 않는 번호를 받으면 다른 번호를 받게 한다. 그대로 두면 그 서버를 부르는 시험이 드물게 `fetch failed`
// (까닭은 `bad port`)로 실패한다. 코어(startCoreServer)는 스스로 하지만 시험의 가짜 서버는 여러 파일에 있어서 여기서 한 번에 한다.
import net from 'node:net';
import { blockedPort } from '../packages/core/src/host/ports.ts';

const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (...args) {
  const at = args[0];
  if ((typeof at === 'object' && at ? at.port : at) !== 0) return listen.apply(this, args);
  // 막힌 번호로 열린 것은 알리지 않고 닫은 뒤 다시 연다. 부른 쪽의 콜백은 'listening' 을 한 번 기다리므로 다시 넘기지 않는다
  const emit = this.emit;
  let again = false;
  this.emit = (event, ...rest) => {
    if (event === 'listening' && blockedPort(this.address()?.port)) {
      again = true;
      this.close();
      return true;
    }
    if (event === 'close' && again) {
      again = false;
      listen.apply(this, args.filter((a) => typeof a !== 'function'));
      return true;
    }
    if (event === 'listening' || event === 'error') this.emit = emit;
    return emit.call(this, event, ...rest);
  };
  return listen.apply(this, args);
};
