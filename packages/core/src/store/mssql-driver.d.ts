// SQL Server 드라이버(mssql)는 형식 파일을 싣지 않는다. 코어가 쓰는 것만 mssql.ts 의 MsDriver 에 적고, 꾸러미 자체는 형식 없이 부른다(032 45.1절).
declare module 'mssql';
