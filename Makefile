.PHONY: up down seed test repair-lp-101 logs reset

up:
	docker compose up -d --build

seed:
	docker compose exec api npm run seed

repair-lp-101:
	docker compose exec api npm run repair:lp-101

test:
	docker compose exec -e DB_HOST=mysql api npm test
	docker compose exec web npm test

logs:
	docker compose logs -f api worker

down:
	docker compose down

reset:
	docker compose down -v
