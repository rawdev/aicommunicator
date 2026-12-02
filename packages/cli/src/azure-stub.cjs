// 설치 패키지의 SQL Server 드라이버(drivers/mssql.cjs)에 @azure/identity, @azure/keyvault-keys, @azure/core-auth 대신 묶는 작은 모듈(032 45.1절 2번).
// 그 꾸러미들은 Azure 로그인(Entra ID)과 Always Encrypted 에만 쓰이고 42MB 라 싣지 않는다. SQL 로그인(사용자와 비밀번호)은 이것과 상관없이 된다.
// 드라이버가 만드는 자격 증명과 키 저장소는 만들 때 거절하고, 받은 자격 증명이 토큰 자격 증명인지 묻는 함수는 아니라고 답한다.
'use strict';

function unsupported(name) {
  return class {
    constructor() {
      throw new Error(`Azure sign-in is not supported (${name}). Use a SQL login with a user and a password`);
    }
  };
}

module.exports = {
  isTokenCredential: () => false,
  DefaultAzureCredential: unsupported('DefaultAzureCredential'),
  ClientSecretCredential: unsupported('ClientSecretCredential'),
  ManagedIdentityCredential: unsupported('ManagedIdentityCredential'),
  UsernamePasswordCredential: unsupported('UsernamePasswordCredential'),
  KeyClient: unsupported('KeyClient'),
  CryptographyClient: unsupported('CryptographyClient'),
};
