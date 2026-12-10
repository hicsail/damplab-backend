import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { AppModule } from './../src/app.module';
import { ConfigModule } from '@nestjs/config';

const mockConfig = (): any => ({
  auth: {
    /* jwksEndpoint is gotten with getOrThrow and has no default, so needs to be mocked here */
    jwksEndpoint: 'no'
  }
});

describe('AppController (e2e)', () => {
  let app: INestApplication;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        AppModule,
        ConfigModule.forRoot({
          load: [mockConfig]
        })
      ]
    }).compile();

    app = moduleFixture.createNestApplication();
    // Listen on a fixed loopback address so supertest never targets a port another local process holds.
    await app.listen(0, '127.0.0.1');
  });

  afterEach(async () => {
    await app.close();
  });

  it('/ (GET)', () => {
    return request(app.getHttpServer()).get('/').expect(200).expect('Hello DampLab!');
  });
});
